// Starts the program for real and talks to it the ways scripts and agents do. Build it first:
//   blood build app/service_dev -o /tmp/cutboard && CUTBOARD_TEST_BINARY=/tmp/cutboard bun test ./app/service_dev/processes.test.ts
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const binary = process.env.CUTBOARD_TEST_BINARY ? resolve(process.env.CUTBOARD_TEST_BINARY) : "";
const fonts = resolve(import.meta.dir, "../../assets/fonts/bundled.ttc");
const box = (id: string, x = 0) => ({ id, type: "rectangle", x, y: 0, width: 100, height: 80 });

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Reply = { [key: string]: any };

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function home() {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-service-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH ?? "",
    CUTBOARD_HOME: join(directory, "home"),
    CUTBOARD_FONTS: fonts,
    CODEX_BIN: join(directory, "codex"),
  };
  await mkdir(env.CUTBOARD_HOME);
  const file = join(directory, "drawing.excalidraw");
  const run = async (args: string[], stdin?: string) => {
    const child = Bun.spawn([binary, ...args], { cwd: directory, env, stdout: "pipe", stderr: "pipe", stdin: stdin === undefined ? "ignore" : new Blob([stdin]) });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, exitCode };
  };
  const ask = async (method: string, params: Json = {}, ...flags: string[]): Promise<Reply> => {
    const { stdout, stderr, exitCode } = await run(["--file", file, "--json", ...flags, "call", method, JSON.stringify(params)]);
    if (exitCode !== 0) throw new Error(stderr);
    return JSON.parse(stdout);
  };
  const live = async () => (await ask("get_scene")).elements.map((element: Reply) => element.id);
  return { directory, env, file, run, ask, live };
}

type Home = Awaited<ReturnType<typeof home>>;

/** A process that keeps the drawing open, and what it said about itself. */
async function serve(at: Home, ...flags: string[]) {
  const child = Bun.spawn([binary, "--file", at.file, "--json", ...flags, "serve"], { cwd: at.directory, env: at.env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  cleanups.push(() => { child.kill("SIGKILL"); return child.exited; });
  const reader = child.stdout.getReader();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error(await new Response(child.stderr).text());
    text += Buffer.from(value).toString();
  }
  const about = JSON.parse(text) as { address: string; enginePid: number; filePath: string };
  return { child, ...about, socket: about.address.slice("unix:".length) };
}

/** The stand-in for a window: everything but the window. */
async function openWindow(at: { directory: string; env: Record<string, string> }, env: Record<string, string>, ...args: string[]) {
  const child = Bun.spawn([binary, ...args], { cwd: at.directory, env: { ...at.env, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  cleanups.push(() => { child.kill("SIGKILL"); return child.exited; });
  const reader = child.stdout.getReader();
  let text = "";
  const line = async () => {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) throw new Error(await new Response(child.stderr).text());
      text += Buffer.from(value).toString();
    }
    const [first, ...rest] = text.split("\n");
    text = rest.join("\n");
    return first!;
  };
  return { child, address: await line(), line };
}

/** Lines over a socket, with nothing of the program's own client. */
async function dial(where: string | number) {
  const socket: Socket = typeof where === "number" ? createConnection(where, "127.0.0.1") : createConnection(where);
  socket.setMaxListeners(100);
  cleanups.push(() => { socket.destroy(); });
  const lines: string[] = [];
  const waiting: ((line: string) => void)[] = [];
  let rest = "";
  socket.setEncoding("utf8");
  socket.on("data", (data: string) => {
    const parts = (rest + data).split("\n");
    rest = parts.pop()!;
    for (const line of parts) { const next = waiting.shift(); if (next) next(line); else lines.push(line); }
  });
  socket.on("error", () => {});
  await new Promise<void>((done, fail) => { socket.once("connect", done); socket.once("error", fail); });
  const read = () => lines.length ? Promise.resolve(JSON.parse(lines.shift()!) as Reply) : new Promise<Reply>(done => waiting.push(line => done(JSON.parse(line))));
  const ask = (method: string, params: Json = {}) => { socket.write(`${JSON.stringify({ id: 1, method, params })}\n`); return read(); };
  return { socket, read, ask };
}

describe.skipIf(!binary)("the program", () => {
  test("fullscreen requires a window and a refused command leaves other modes alone", async () => {
    const at = await home();
    await at.ask("create_elements", { elements: [box("a")] });
    await expect(at.ask("set_interface", { fullscreen: true })).rejects.toThrow("NO_WINDOW");
    await serve(at);
    await expect(at.ask("set_interface", { fullscreen: true, zenMode: true })).rejects.toThrow("NO_WINDOW");
    expect((await at.ask("get_state")).ui).toMatchObject({ fullscreen: false, zenMode: false });
  });

  test("changes a file by itself, saves it, and keeps two processes from overwriting each other", async () => {
    const at = await home();
    expect(await at.ask("create_elements", { elements: [box("first")] })).toMatchObject({ ids: ["first"] });
    const calls = await Promise.all(Array.from({ length: 8 }, (_, i) => at.ask("create_elements", { elements: [box(`e${i}`, i * 200)] })));
    expect(calls.length).toBe(8);
    const saved = JSON.parse(await readFile(at.file, "utf8"));
    expect(saved.elements.map((element: Reply) => element.id).sort()).toEqual(["e0", "e1", "e2", "e3", "e4", "e5", "e6", "e7", "first"]);
    // Looking changes nothing.
    const before = statSync(at.file).mtimeMs;
    await at.live();
    await at.ask("export_file", { format: "svg" });
    expect(statSync(at.file).mtimeMs).toBe(before);
    expect(await readdir(at.directory)).toEqual(["drawing.excalidraw", "home"]);
  }, 60_000);

  test("a zero-byte file can start a drawing but importing it cannot erase one", async () => {
    const at = await home();
    await writeFile(at.file, "");
    await at.ask("create_elements", { elements: [box("mine")] });
    const saved = await readFile(at.file, "utf8");
    const path = join(at.directory, "partial.excalidraw");
    await writeFile(path, "");

    await expect(at.ask("import_file", { path })).rejects.toThrow("INVALID_FILE");
    expect(await readFile(at.file, "utf8")).toBe(saved);
    await expect(at.ask("inspect_file", { path })).rejects.toThrow("INVALID_FILE");
  });

  test("editing or importing a drawing with an unsupported element leaves both files intact", async () => {
    const at = await home();
    const original = JSON.stringify({ type: "excalidraw", elements: [box("mine")] });
    const other = join(at.directory, "other.excalidraw");
    await writeFile(other, original);
    for (const element of [{ ...box("next"), type: "futureWidget" }, { id: "incomplete" }, null, { ...box("bad"), link: {} }]) {
      const input = JSON.stringify({ type: "excalidraw", elements: [box("first"), element] });
      await writeFile(at.file, input);
      await expect(at.ask("create_elements", { elements: [box("new")] })).rejects.toThrow("INVALID_FILE");
      expect(await readFile(at.file, "utf8")).toBe(input);
      const result = await at.run(["--file", other, "import_file", JSON.stringify({ path: at.file })]);
      expect(result.stderr).toContain("INVALID_FILE");
      expect(await readFile(other, "utf8")).toBe(original);
    }
  });

  test("a one-off edit needs a drawing file and exporting cannot flatten the source picture", async () => {
    const at = await home();
    const picture = join(at.directory, "plan.excalidraw.svg");
    const data = Buffer.from(JSON.stringify({ type: "excalidraw", elements: [box("mine")] })).toString("base64");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-start -->${data}<!-- payload-end --></metadata></svg>`;
    await writeFile(picture, svg);
    const run = (method: string, params: Json = {}) => at.run(["--file", picture, "--json", "call", method, JSON.stringify(params)]);
    expect((await run("get_scene")).stdout).toContain('"mine"');
    expect((await run("create_elements", { elements: [box("lost")] })).stderr).toContain("NEEDS_PATH");
    expect((await run("export_file", { format: "svg", path: picture })).stderr).toContain("FILE_CONFLICT");
    expect(await readFile(picture, "utf8")).toBe(svg);
    expect((await run("save", { path: at.file })).exitCode).toBe(0);
    await at.ask("create_elements", { elements: [box("new")] });
    expect(await at.live()).toEqual(["mine", "new"]);
    const target = join(at.directory, "copy.svg");
    expect((await run("export_file", { format: "svg", path: target })).exitCode).toBe(0);
    expect(await readFile(target, "utf8")).toContain("<svg");
  });

  test("discarding a recovered edit from the CLI leaves the original file untouched", async () => {
    const at = await home();
    const original = JSON.stringify({ type: "excalidraw", version: 2, elements: [box("saved")], appState: {}, files: {} });
    await writeFile(at.file, original);
    const window = await openWindow(at, { CUTBOARD_STAND_IN: "1" }, "--file", at.file);
    await at.ask("create_elements", { elements: [box("unsaved", 200)] });
    expect((await at.ask("get_state")).dirty).toBe(true);

    const copies = new Bun.Glob("state/recovery/*.json");
    const deadline = performance.now() + 3000;
    while (copies.scanSync(at.env.CUTBOARD_HOME).next().done) {
      if (performance.now() >= deadline) throw new Error("Timed out waiting for the recovery copy");
      await Bun.sleep(25);
    }
    // The stand-in answers the next call only after it finishes writing the copy.
    expect((await at.ask("get_state", {}, "--no-start")).persistenceError).toBeNull();
    window.child.kill("SIGKILL");
    await window.child.exited;

    expect(await at.live()).toEqual(["saved", "unsaved"]);
    await at.ask("discard_changes");
    expect(await at.live()).toEqual(["saved"]);
    expect(await readFile(at.file, "utf8")).toBe(original);
  });

  test("save protects a replacement with the same size and modification time", async () => {
    const at = await home();
    const stamp = new Date("2025-01-01T00:00:00Z");
    const replace = async (id: string) => {
      const text = JSON.stringify({ type: "excalidraw", version: 2, elements: [box(id)] });
      const incoming = join(at.directory, "incoming.excalidraw");
      await writeFile(incoming, text);
      await utimes(incoming, stamp, stamp);
      await rename(incoming, at.file);
      return text;
    };
    await replace("first");
    await serve(at);
    const theirs = await replace("other");
    const save = await at.run(["--file", at.file, "call", "save"]);
    expect(save.stderr).toContain("FILE_CONFLICT");
    expect(await readFile(at.file, "utf8")).toBe(theirs);
  });

  test("reads parameters from a word, a file and stdin, and says what is wrong", async () => {
    const at = await home();
    await writeFile(join(at.directory, "edits.json"), JSON.stringify({ commands: [
      { method: "create_elements", params: { elements: [box("a"), box("b", 200)] } },
      { method: "update_elements", params: { updates: [{ id: "a", fields: { x: 45 } }] } },
    ] }));
    expect((await at.run(["--file", at.file, "call", "batch", "@edits.json"])).exitCode).toBe(0);
    const text = await at.run([`--file=${at.file}`, "text", "-"], JSON.stringify({ text: "Hello", x: 0, y: 300 }));
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toBe(`${JSON.stringify(JSON.parse(text.stdout), null, 2)}\n`);
    expect((await at.ask("get_scene")).elements.map((element: Reply) => element.x)).toEqual([45, 200, 0]);
    expect((await at.run(["--file", at.file, "export", '{"format":"svg","path":"relative.svg"}'])).exitCode).toBe(0);
    expect(await readFile(join(at.directory, "relative.svg"), "utf8")).toContain("<svg");

    for (const [args, message] of [
      [["create", "[]"], "JSON object"],
      [["create", "{"], "JSON object"],
      [["create", "@missing.json"], "missing.json"],
      [["call", "not_a_command"], "METHOD_NOT_FOUND"],
      [["update", '{"updates":[{"id":"nobody","fields":{}}]}'], "nobody"],
      [["undo", "{}", "{}"], "one JSON object"],
      [["--no-start", "scene"], "NOT_RUNNING"],
      [["--fil", "x"], "--fil"],
      [["call"], "Usage"],
    ] as const) {
      const failed = await at.run(["--file", at.file, ...args]);
      expect(failed).toMatchObject({ exitCode: 1, stdout: "" });
      expect(failed.stderr).toContain(message);
    }
    expect((await at.run(["help"])).stdout).toStartWith("Usage: cutboard");
    expect(JSON.parse((await at.run(["help", "create"])).stdout)).toMatchObject({ name: "create_elements", inputSchema: { type: "object" } });
    expect(JSON.parse((await at.run(["commands"])).stdout).commands.length).toBe(99);
  }, 60_000);

  test("searches go on beside everything else, and end when they are cancelled or nobody waits for them", async () => {
    const at = await home();
    // Notes that it runs and that it was ended; "quick" gets an answer whose picture is in this computer's network.
    await writeFile(at.env.CODEX_BIN, `#!/bin/sh
for word; do last=$word; done
case "$last" in *quick*) cat > result.json <<'END'
{"candidates":[{"title":"Mark","entity":"Fixture","sourcePageUrl":"https://fixture.example/","sourceKind":"official","rationale":"It is.","assetUrl":"http://127.0.0.1/mark.svg","svgColor":null,"license":null,"licenseUrl":null}]}
END
exit;; esac
trap 'echo ended >> ${at.directory}/ended; exit' TERM
echo started >> ${at.directory}/started
sleep 60 & wait
`, { mode: 0o755 });
    const count = async (name: string) => existsSync(join(at.directory, name)) ? (await readFile(join(at.directory, name), "utf8")).split("\n").length - 1 : 0;
    const until = async (name: string, wanted: number) => { while (await count(name) < wanted) await Bun.sleep(10); };
    const slow = (jobId?: string) => ({ query: "slow", research: true, ...(jobId ? { jobId } : {}) });

    // Without anybody who has the drawing.
    const found = await at.ask("asset_search", { query: "quick", research: true, jobId: "alone" });
    expect(found).toMatchObject({ jobId: "alone", candidates: [{ title: "Mark", assetUrl: "http://127.0.0.1/mark.svg" }] });
    expect(found.warnings).toEqual(["Preview unavailable for Mark: Private asset URLs are not allowed."]);
    expect((await at.ask("asset_search", { query: "A photo", kind: "image" })).warnings[0]).toContain("research");

    const host = await serve(at);
    const wires = await Promise.all(Array.from({ length: 6 }, () => dial(host.socket)));
    const searches = wires.slice(0, 4).map((wire, i) => wire.ask("asset_search", slow(`job ${i}`)));
    await until("started", 4);
    expect((await wires[4]!.ask("asset_search", slow("job 0"))).error.message).toBe("Asset search job 0 is already running.");
    expect((await wires[4]!.ask("asset_search", slow())).error.message).toContain("Four asset searches");
    // Drawing goes on.
    await at.ask("create_elements", { elements: [box("meanwhile")] });
    expect((await wires[5]!.ask("asset_cancel", { jobId: "job 0" })).result).toMatchObject({ jobId: "job 0", cancelled: true });
    expect((await searches[0]!).error.code).toBe("CANCELLED");
    expect((await wires[5]!.ask("asset_cancel", { jobId: "job 0" })).result.cancelled).toBe(false);
    wires[1]!.socket.destroy();
    await until("ended", 2);
    expect((await wires[4]!.ask("asset_search", { query: "quick", research: true })).result.candidates).toHaveLength(1);
    host.child.kill("SIGTERM");
    expect(await host.child.exited).toBe(0);
    expect(await count("ended")).toBe(4);
    expect(await readdir(join(at.env.CUTBOARD_HOME, "run"))).not.toContainEqual(expect.stringMatching(/^asset-search/));
  }, 60_000);

  test("a search over MCP leaves other tools free, and rpc answers one when it is done", async () => {
    const at = await home();
    await writeFile(at.env.CODEX_BIN, `#!/bin/sh
trap 'echo ended >> ${at.directory}/ended; exit' TERM
echo started >> ${at.directory}/started
sleep 60 & wait
`, { mode: 0o755 });
    const has = async (name: string, lines: number) => { while (!existsSync(join(at.directory, name)) || (await readFile(join(at.directory, name), "utf8")).split("\n").length <= lines) await Bun.sleep(10); };
    const mcp = new Client({ name: "cutboard-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: at.env, stderr: "pipe" }));
    cleanups.push(() => mcp.close());
    const search = (args: Reply, options = {}) => mcp.callTool({ name: "asset_search", arguments: { query: "slow", research: true, ...args } }, undefined, options);
    const named = search({ jobId: "mine" });
    await has("started", 1);
    expect((await mcp.callTool({ name: "create_elements", arguments: { elements: [box("a")] } })).isError).not.toBe(true);
    expect((await mcp.callTool({ name: "asset_cancel", arguments: { jobId: "mine" } })).structuredContent).toMatchObject({ cancelled: true });
    expect((await named).isError).toBe(true);
    // The client gives up on the message.
    const giveUp = new AbortController();
    const dropped = search({}, { signal: giveUp.signal }).catch(() => "dropped");
    await has("started", 2);
    giveUp.abort();
    expect(await dropped).toBe("dropped");
    await has("ended", 2);
    void search({}).catch(() => {});
    await has("started", 3);
    await mcp.close();
    await has("ended", 3);

    const lines = [{ id: 1, method: "asset_search", params: { query: "slow", research: true, jobId: "r" } }, { id: 2, method: "ping" }];
    const rpc = Bun.spawn([binary, "--file", at.file, "rpc"], { cwd: at.directory, env: at.env, stdout: "pipe", stdin: "pipe" });
    rpc.stdin.write(`${lines.map(line => JSON.stringify(line)).join("\n")}\n`);
    await has("started", 4);
    rpc.stdin.write(`${JSON.stringify({ id: 3, method: "asset_cancel", params: { jobId: "r" } })}\n`);
    rpc.stdin.end();
    const answers = (await new Response(rpc.stdout).text()).trim().split("\n").map(line => JSON.parse(line) as Reply);
    expect(answers.map(answer => answer.id).sort()).toEqual([1, 2, 3]);
    expect(answers.find(answer => answer.id === 1)!.error.code).toBe("CANCELLED");
    expect(await rpc.exited).toBe(0);
  }, 60_000);

  test("one drawing for the command line, MCP and the socket", async () => {
    const at = await home();
    const host = await serve(at);
    expect(host.filePath).toBe(at.file);
    const again = JSON.parse((await at.run(["--file", at.file, "--json", "serve"])).stdout);
    expect(again.enginePid).toBe(host.enginePid);

    const mcp = new Client({ name: "cutboard-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: at.env, stderr: "pipe" }));
    cleanups.push(() => mcp.close());
    await at.ask("create_elements", { elements: [{ ...box("shared", 400), y: 250, height: 60, angle: Math.PI / 2 }] });
    const seen = await mcp.callTool({ name: "get_scene", arguments: {} });
    expect((seen.structuredContent as Reply).elements[0]).toMatchObject({ id: "shared", x: 400 });

    const failed = await mcp.callTool({ name: "batch", arguments: { commands: [
      { method: "update_elements", params: { updates: [{ id: "shared", fields: { x: 999 } }] } },
      { method: "not_a_command", params: {} },
    ] } });
    expect(failed.isError).toBe(true);
    expect((failed.content as Reply[])[0]!.text).toContain("not_a_command");
    expect((await at.ask("get_scene")).elements[0].x).toBe(400);

    expect((await mcp.callTool({ name: "set_dimension", arguments: { ids: ["shared"], property: "width", value: 200 } })).isError).not.toBe(true);
    expect((await at.ask("get_scene")).elements[0]).toMatchObject({ x: 350, y: 300, width: 200, height: 60 });
    expect((await mcp.callTool({ name: "undo", arguments: {} })).structuredContent).toMatchObject({ changed: true });
    expect((await at.ask("get_scene")).elements[0]).toMatchObject({ x: 400, y: 250, width: 100 });
    await at.ask("undo");
    expect(await at.live()).toEqual([]);

    const wire = await dial(host.socket);
    expect((await wire.ask("redo")).result).toMatchObject({ changed: true });
    expect(await at.live()).toEqual(["shared"]);
  }, 60_000);

  test("MCP lists the commands with their schemas and shows the drawing", async () => {
    const at = await home();
    const mcp = new Client({ name: "cutboard-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: at.env, stderr: "pipe" }));
    cleanups.push(() => mcp.close());
    expect(mcp.getServerVersion()).toMatchObject({ name: "cutboard" });
    expect(mcp.getInstructions()).toContain("get_scene");
    const { tools } = await mcp.listTools();
    const manifest = JSON.parse((await at.run(["commands"])).stdout).commands as Reply[];
    for (const tool of tools) expect(tool.inputSchema).toEqual(manifest.find(command => command.name === tool.name)!.inputSchema);
    expect(tools.map(tool => tool.name)).toContain("create_elements");

    // Nobody has the drawing: this process holds it, and the command line reaches it here.
    await mcp.callTool({ name: "create_elements", arguments: { elements: [box("a")] } });
    await at.ask("create_elements", { elements: [box("b", 300)] }, "--no-start");
    const shot = await mcp.callTool({ name: "export_file", arguments: { format: "png" } });
    const image = (shot.content as Reply[]).find(item => item.type === "image")!;
    expect(Buffer.from(image.data, "base64").subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(shot.structuredContent).not.toHaveProperty("data");
    const placed = await mcp.callTool({ name: "export_file", arguments: { format: "png", path: "out.png" } });
    expect(placed.structuredContent).toMatchObject({ path: join(at.directory, "out.png") });

    const images = await mcp.callTool({ name: "add_images", arguments: { paths: ["missing.png", "out.png"], x: 500, y: 300 } });
    expect((images.structuredContent as Reply).ids.length).toBe(1);
    expect((images.structuredContent as Reply).warnings[0]).toContain(join(at.directory, "missing.png"));
    expect((await mcp.callTool({ name: "create_elements", arguments: { elements: "no" } })).isError).toBe(true);
    await mcp.close();
    expect(JSON.parse(await readFile(at.file, "utf8")).elements.length).toBe(3);
    expect(await readdir(join(at.env.CUTBOARD_HOME, "run"))).not.toContainEqual(expect.stringMatching(/\.(sock|at)$/));
  }, 60_000);

  test("rpc keeps one client over many lines, also for a gesture", async () => {
    const at = await home();
    const requests = [
      { id: "a", method: "set_tool", params: { tool: "rectangle" } },
      ...(["down", "move", "move", "up"] as const).map((phase, i) => ({ id: i, method: "canvas_input", params: { event: { type: "pointer", phase, x: 100 + i * 50, y: 100 + i * 30 } } })),
      { id: "s", method: "get_scene" },
    ];
    const { stdout, exitCode } = await at.run(["--file", at.file, "rpc"], `${requests.map(request => JSON.stringify(request)).join("\n")}\nnot json\n{"id":9,"method":"nope"}`);
    expect(exitCode).toBe(0);
    const answers = stdout.trim().split("\n").map(line => JSON.parse(line) as Reply);
    expect(answers.map(answer => answer.id)).toEqual(["a", 0, 1, 2, 3, "s", null, 9]);
    expect(answers[5]!.result.elements[0]).toMatchObject({ type: "rectangle", width: 100, height: 60 });
    expect(answers[6]!.error.code).toBe("INVALID_REQUEST");
    expect(answers[7]!.error.code).toBe("METHOD_NOT_FOUND");
    expect(await at.live()).toEqual([answers[5]!.result.elements[0].id]);
  }, 60_000);

  test("subscribers hear what others changed, and slow or silent clients hold nobody up", async () => {
    const at = await home();
    const host = await serve(at);
    const listener = await dial(host.socket);
    const first = (await listener.ask("subscribe")).result;
    expect(first.document.elements).toEqual([]);
    const silent = await dial(host.socket);
    silent.socket.write('{"id":1,"meth');
    // Asks for far more than it reads.
    const greedy = await dial(host.socket);
    greedy.socket.pause();
    for (let i = 0; i < 500; i++) greedy.socket.write(`{"id":${i},"method":"commands"}\n`);

    await at.ask("create_elements", { elements: [box("a"), box("b", 200)] });
    const event = await listener.read();
    expect(event).toMatchObject({ event: "changed", elements: ["a", "b"], deleted: [] });
    expect(event.revision).toBeGreaterThan(first.revision);
    await at.ask("delete_elements", { ids: ["a"] });
    let next = await listener.read();
    while (!next.deleted.length) next = await listener.read();
    expect(next).toMatchObject({ event: "changed", deleted: ["a"] });
    greedy.socket.resume();
    let last = await greedy.read();
    while (last.id !== 499) last = await greedy.read();
    expect(last.result.commands.length).toBe(99);
  }, 60_000);

  test("the socket is private and answers nonsense with an error", async () => {
    const at = await home();
    const host = await serve(at);
    expect(statSync(host.socket).mode & 0o777).toBe(0o600);
    expect(statSync(join(host.socket, "..")).mode & 0o777).toBe(0o700);
    const wire = await dial(host.socket);
    for (const line of ["GET / HTTP/1.1", "[]", "{}", '{"id":1}', '{"id":{},"method":"ping"}', '{"id":1,"method":"ping","params":[]}', "\u0000\u0001"]) {
      wire.socket.write(`${line}\n`);
      expect((await wire.read()).error.code).toBe("INVALID_REQUEST");
    }
    expect((await wire.ask("ping")).result.enginePid).toBe(host.enginePid);
    const long = await dial(host.socket);
    const chunk = "x".repeat(1024 * 1024);
    for (let i = 0; i < 70; i++) if (!long.socket.write(chunk)) await new Promise<void>(done => long.socket.once("drain", done));
    long.socket.write("\n");
    expect((await long.read()).error.code).toBe("REQUEST_TOO_LARGE");
    expect((await long.ask("ping")).result.enginePid).toBe(host.enginePid);
  }, 60_000);

  test("a long data folder still lets commands reach the open drawing", async () => {
    const at = await home();
    at.env.CUTBOARD_HOME = join(at.directory, "project-".repeat(16));
    await mkdir(at.env.CUTBOARD_HOME);
    const host = await serve(at);
    await at.ask("create_elements", { elements: [box("a")] }, "--no-start");
    expect((await at.ask("ping", {}, "--no-start")).enginePid).toBe(host.enginePid);
    expect(await at.live()).toEqual(["a"]);
  }, 20_000);

  test("ending the process saves the drawing and leaves no socket; a killed one is replaced", async () => {
    const at = await home();
    const host = await serve(at);
    await at.ask("create_elements", { elements: [box("a")] });
    host.child.kill("SIGTERM");
    expect(await host.child.exited).toBe(0);
    expect(existsSync(host.socket)).toBe(false);
    expect(JSON.parse(await readFile(at.file, "utf8")).elements.length).toBe(1);

    const socket = join(at.env.CUTBOARD_HOME, "run", "mine.sock");
    const second = await serve(at, "--socket", socket);
    expect(second.socket).toBe(socket);
    second.child.kill("SIGKILL");
    await second.child.exited;
    expect(existsSync(socket)).toBe(true);
    expect(await at.live()).toEqual(["a"]);
    const third = await serve(at, "--socket", socket);
    expect((await at.run(["--socket", socket, "--file", join(at.directory, "other.excalidraw"), "scene"])).stderr).toContain("owns");
    third.child.kill("SIGTERM");
    await third.child.exited;

    await writeFile(join(at.env.CUTBOARD_HOME, "run", "text.sock"), "precious");
    const refused = await at.run(["--file", at.file, "--socket", join(at.env.CUTBOARD_HOME, "run", "text.sock"), "serve"]);
    expect(refused.stderr).toContain("UNSAFE_SOCKET");
    expect(await readFile(join(at.env.CUTBOARD_HOME, "run", "text.sock"), "utf8")).toBe("precious");
    await mkdir(join(at.directory, "open"), { mode: 0o755 });
    expect((await at.run(["--file", at.file, "--socket", join(at.directory, "open", "a.sock"), "serve"])).stderr).toContain("UNSAFE_SOCKET_DIRECTORY");
  }, 60_000);

  test("links and files are checked before a window opens", async () => {
    const at = await home();
    const drawing = join(at.directory, "Drawing with spaces.excalidraw");
    await writeFile(drawing, JSON.stringify({ type: "excalidraw", version: 2, elements: [{ ...box("one"), groupIds: ["pair"] }], appState: {}, files: {} }));
    const link = (type: string, id: string, document = drawing) => `cutboard-native://element?${new URLSearchParams({ document, id, type })}`;
    // This build has no window, and says what one would show.
    for (const word of [drawing, "Drawing with spaces.excalidraw", pathToFileURL(drawing).href, link("element", "one"), link("group", "pair")]) {
      const opened = await at.run([word]);
      expect(opened.exitCode).toBe(3);
      expect(opened.stderr).toContain(drawing);
    }
    const uri = pathToFileURL(drawing).href;
    for (const word of [
      link("element", "missing"), link("group", "missing"), link("element", "one", "relative.excalidraw"), `${link("element", "one")}&id=other`, link("unexpected", "one"),
      "https://element?document=/tmp/file&id=a&type=element", "cutboard-native://other?document=/tmp/file&id=a&type=element",
      uri.replace("file:///", "file://remote.invalid/"), `${uri}?download=1`, `${uri}#element`, "file:///tmp/a%00.excalidraw",
    ]) {
      const rejected = await at.run([word]);
      expect(rejected).toMatchObject({ exitCode: 1, stdout: "" });
      expect(rejected.stderr).not.toBe("");
    }
    expect((await at.run(["--file", at.file, uri])).exitCode).toBe(1);
    const library = "cutboard-native://library#addLibrary=https%3A%2F%2Flibraries.excalidraw.com%2Flibraries%2Fa.excalidrawlib&token=t";
    expect((await at.run([library])).exitCode).toBe(3);
    expect((await at.run(["--file", at.file, library])).exitCode).toBe(1);
    expect((await at.run(["cutboard-native://library"])).exitCode).toBe(1);
  }, 60_000);

  test("a call to a running Cutboard takes less than 10 ms with the start of the process", async () => {
    const at = await home();
    await serve(at);
    await at.ask("create_elements", { elements: Array.from({ length: 200 }, (_, i) => box(`e${i}`, i * 120)) });
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const start = Bun.nanoseconds();
      const child = Bun.spawnSync([binary, "--file", at.file, "--json", "selection"], { cwd: at.directory, env: at.env });
      times.push((Bun.nanoseconds() - start) / 1e6);
      expect(child.exitCode).toBe(0);
    }
    times.sort((a, b) => a - b);
    console.log(`selection: median ${times[30]!.toFixed(2)} ms, slowest ${times[59]!.toFixed(2)} ms`);
    expect(times[30]!).toBeLessThan(10);
  }, 60_000);

  test("starting and closing a server leave unrelated files in the socket folder alone", async () => {
    const at = await home();
    const folder = join(at.env.CUTBOARD_HOME, "run");
    await mkdir(folder, { mode: 0o700 });
    const notes = join(folder, "1234567890abcdef.sock");
    await writeFile(notes, "keep these notes");
    const killed = await serve(at);
    killed.child.kill("SIGKILL");
    await killed.child.exited;
    expect(existsSync(killed.socket)).toBe(true);
    const host = await serve(at);
    expect(existsSync(killed.socket)).toBe(false);
    expect(await readFile(notes, "utf8")).toBe("keep these notes");
    await rename(host.socket, join(folder, "moved.sock"));
    await writeFile(host.socket, "keep this replacement too");
    host.child.kill("SIGTERM");
    expect(await host.child.exited).toBe(0);
    expect(await readFile(host.socket, "utf8")).toBe("keep this replacement too");
  }, 20_000);

  test("a named loopback socket refuses an ordinary file", async () => {
    const at = await home();
    const door = join(at.directory, "drawing.excalidraw");
    await writeFile(door, "precious");
    await expect(openWindow(at, { CUTBOARD_STAND_IN: "loopback" }, "--socket", door)).rejects.toThrow("UNSAFE_SOCKET");
    expect(await readFile(door, "utf8")).toBe("precious");
  }, 20_000);

  test("the transport of Windows answers only those who know the secret", async () => {
    const at = await home();
    const door = join(at.directory, "door");
    await openWindow(at, { CUTBOARD_STAND_IN: "loopback" }, "--socket", door);
    const [, port, secret] = (await readFile(door, "utf8")).split(":");
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect((await stat(join(at.env.CUTBOARD_HOME, "run"))).mode & 0o777).toBe(0o700);
    const answerTo = async (text: string) => {
      const socket = createConnection(Number(port), "127.0.0.1");
      let heard = "";
      socket.on("data", data => { heard += data; });
      socket.on("error", () => {});
      socket.write(text);
      await new Promise(done => socket.once("close", done));
      return heard;
    };
    const request = `${JSON.stringify({ id: 1, method: "ping", params: {} })}\n`;
    expect(await answerTo(`POST / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: text/plain\r\n\r\n${request}`)).toBe("");
    expect(await answerTo(`${"0".repeat(64)}\n${request}`)).toBe("");
    expect(await answerTo(request)).toBe("");
    expect(await answerTo("x".repeat(100_000))).toBe("");
    const trusted = await dial(Number(port));
    trusted.socket.write(`${secret}\n`);
    expect(await trusted.ask("create_elements", { elements: [box("known")] })).toMatchObject({ result: { ids: ["known"] } });
    const called = await at.run(["--socket", door, "--json", "call", "get_scene"]);
    expect(JSON.parse(called.stdout).elements.map((element: Reply) => element.id)).toEqual(["known"]);
  });

  test("a window takes the drawing over from an agent, who goes on in it, and gets it back when the window is killed", async () => {
    const at = await home();
    const client = new Client({ name: "test", version: "1" });
    cleanups.push(() => client.close());
    await client.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: at.env }));
    const agent = async (name: string, args: Reply = {}) => (await client.callTool({ name, arguments: args })).structuredContent as Reply;
    await agent("create_elements", { elements: [box("agent")] });

    const window = await openWindow(at, { CUTBOARD_STAND_IN: "1" }, "--file", at.file);
    const ids = async () => (await agent("get_scene")).elements.map((element: Reply) => element.id);
    expect(await ids()).toEqual(["agent"]);
    await agent("create_elements", { elements: [box("later", 200)] });
    expect((await at.ask("ping")).enginePid).toBe(window.child.pid);
    // One drawing and one history, whoever asks.
    expect(await at.live()).toEqual(["agent", "later"]);
    await at.ask("undo");
    expect(await ids()).toEqual(["agent"]);
    await at.ask("redo");

    // Opening it again only brings the window to the front.
    const again = Bun.spawn([binary, at.file], { cwd: at.directory, env: { ...at.env, CUTBOARD_STAND_IN: "1", XDG_ACTIVATION_TOKEN: "token-1" }, stdout: "pipe", stderr: "pipe" });
    expect(await again.exited).toBe(0);
    expect(await window.line()).toBe("raise token-1");

    // The libraries website doesn't say which drawing it was opened from: the window that was used last gets the library.
    const library = "cutboard-native://library#addLibrary=https%3A%2F%2Flibraries.excalidraw.com%2Fa.excalidrawlib&token=t";
    expect((await at.run([library])).exitCode).toBe(0);
    expect(await window.line()).toBe(`library ${library}`);
    expect(await window.line()).toBe("raise ");
    // So does a library file from the file manager.
    expect((await at.run(["shapes.excalidrawlib"])).exitCode).toBe(0);
    expect(await window.line()).toBe(`library ${join(at.directory, "shapes.excalidrawlib")}`);
    expect(await window.line()).toBe("raise ");

    // The window saves this file only when told to. What it had is kept all the same.
    await Bun.sleep(1200);
    expect(JSON.parse(await readFile(at.file, "utf8")).elements.length).toBe(1);
    window.child.kill("SIGKILL");
    await window.child.exited;
    expect(await ids()).toEqual(["agent", "later"]);
    expect((await at.ask("ping")).enginePid).not.toBe(window.child.pid);
  });

  test("an MCP server that wasn't told XDG_RUNTIME_DIR joins the open window instead of owning the drawing too", async () => {
    const at = await home();
    // The folders of a person, and what MCP clients pass on to the servers they start: HOME and PATH.
    const plain = { PATH: at.env.PATH, HOME: join(at.directory, "me"), CUTBOARD_FONTS: fonts };
    const runtime = join(at.directory, "runtime");
    await Promise.all([mkdir(plain.HOME), mkdir(runtime, { mode: 0o700 })]);
    const window = await openWindow({ ...at, env: plain }, { CUTBOARD_STAND_IN: "1", XDG_RUNTIME_DIR: runtime }, "--file", at.file);
    const client = new Client({ name: "test", version: "1" });
    cleanups.push(() => client.close());
    await client.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: plain }));
    await client.callTool({ name: "create_elements", arguments: { elements: [box("agent")] } });
    const wire = await dial(window.address.slice("unix:".length));
    expect((await wire.ask("get_scene")).result.elements.map((element: Reply) => element.id)).toEqual(["agent"]);
  });

  test("calls about web pages are checked and given to the window, and refused without one", async () => {
    const at = await home();
    const client = new Client({ name: "test", version: "1" });
    cleanups.push(() => client.close());
    await client.connect(new StdioClientTransport({ command: binary, args: ["--file", at.file, "mcp"], cwd: at.directory, env: at.env }));
    const said = async (name: string, args: Reply = {}) => {
      const answer = await client.callTool({ name, arguments: args });
      return answer.isError ? (answer.content as { text: string }[])[0]!.text : answer.structuredContent as Reply;
    };
    const [page] = (await at.ask("create_elements", { elements: [{ type: "embeddable", x: 0, y: 0, width: 560, height: 315, link: "https://www.youtube.com/watch?v=gkGMXY0wekg" }, box("box", 700)] })).ids;
    const use = (operation: string, input: Json = {}, id = page) => said("embed_browser", { id, operation, input });
    expect(await use("inspect")).toContain("Open the drawing in one first");

    // This window answers with what it was asked.
    await openWindow(at, { CUTBOARD_STAND_IN: "1" }, "--file", at.file);
    expect(await use("pointer", { x: 10, y: 20 })).toMatchObject({ id: page, operation: "pointer", input: { x: 10, y: 20 } });
    expect(await use("inspect", {}, "nothing")).toContain("NOT_FOUND");
    expect(await use("inspect", {}, "box")).toContain("NO_PAGE");
    expect(await use("pointer", { x: 10 })).toContain("input.y is missing");
    expect(await use("scroll", { x: 1, y: 1, key: "a" })).toContain("input.key is not a field here");
    expect(await said("browser_audio", { muted: false })).toMatchObject({ muted: false });

    // What a page is given or saves is a file of the agent's own folder, and nothing is replaced.
    await writeFile(join(at.directory, "notes.txt"), "notes");
    const choose = (input: Json) => at.ask("embed_browser", { id: page, operation: "choose", input });
    expect((await choose({ paths: ["notes.txt"] })).input.paths).toEqual([join(at.directory, "notes.txt")]);
    await expect(choose({ paths: ["missing.txt"] })).rejects.toThrow("There is no file at");
    await expect(choose({ path: "notes.txt" })).rejects.toThrow("File already exists");
    expect((await choose({ path: "new.txt" })).input.path).toBe(join(at.directory, "new.txt"));

    // Handing a page to the person is no change to the drawing.
    const before = await at.ask("get_scene");
    expect(await said("set_active_embed", { id: page })).toMatchObject({ activeEmbedId: page });
    expect((await at.ask("get_embeds")).activeEmbedId).toBe(page);
    expect(await said("set_active_embed", { id: null })).toMatchObject({ activeEmbedId: null });
    expect((await at.ask("get_scene")).elements).toEqual(before.elements);
  });
});
