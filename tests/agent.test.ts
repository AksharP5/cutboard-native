import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client.ts";
import { createNativeCanvas } from "../engine/upstream";
import { runtimeIdentity } from "../engine/runtime-identity";
import { executionOrigin } from "../engine/runtime-origin";

const sceneSchema = z.object({ elements: z.array(z.object({ id: z.string(), x: z.number(), isDeleted: z.boolean() }).passthrough()) });
const stateSchema = z.object({ enginePid: z.number().int().positive(), filePath: z.string(), revision: z.number() });

describe("external agent integration", () => {
  let directory: string;
  let socket: string;
  let file: string;
  let engine: EngineClient;
  let daemonPid: number | undefined;
  let mcp: Client;
  let transport: StdioClientTransport;

  function testEnvironment(overrides: Record<string, string> = {}) {
    return { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"), CUTBOARD_NO_NOTIFICATIONS: "1", ...overrides };
  }

  async function cli(args: string[], stdin?: string, environment?: Record<string, string>) {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--json", ...args], {
      cwd: directory,
      stdout: "pipe",
      stderr: "pipe",
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      env: testEnvironment(environment),
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, exitCode };
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cutboard-agent-"));
    socket = join(directory, "engine.sock");
    file = join(directory, "drawing.excalidraw");
    // Simultaneous clients must attach to one document, including at first launch.
    const launches = await Promise.all([cli(["serve"]), cli(["serve"])]);
    for (const launch of launches) {
      if (launch.exitCode === 0) daemonPid ??= stateSchema.parse(JSON.parse(launch.stdout)).enginePid;
    }
    for (const launch of launches) {
      if (launch.exitCode !== 0) throw new Error(launch.stderr);
    }
    const first = stateSchema.parse(JSON.parse(launches[0]!.stdout));
    const second = stateSchema.parse(JSON.parse(launches[1]!.stdout));
    daemonPid = first.enginePid;
    expect(second.enginePid).toBe(daemonPid);
    expect(first.filePath).toBe(file);
    engine = await EngineClient.connect({ socket, file, start: false });
    mcp = new Client({ name: "cutboard-test", version: "1.0.0" });
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory,
      env: testEnvironment(),
      stderr: "pipe",
    });
    await mcp.connect(transport);
  }, 60_000);

  afterAll(async () => {
    await mcp?.close();
    engine?.close();
    if (daemonPid) process.kill(daemonPid, "SIGTERM");
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("CLI and MCP share edits, atomic rollback, and undo", async () => {
    const result = await cli(["create", "-"], JSON.stringify({ elements: [{ id: "shared-shape", type: "rectangle", x: 10, y: 20, width: 180, height: 100 }] }));
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const observed = await mcp.callTool({ name: "get_scene", arguments: {} });
    expect(observed.isError).not.toBe(true);
    expect(sceneSchema.parse(observed.structuredContent).elements.find((element) => element.id === "shared-shape")?.x).toBe(10);

    const failed = await mcp.callTool({ name: "batch", arguments: { commands: [
      { method: "update_elements", params: { updates: [{ id: "shared-shape", fields: { x: 999 } }] } },
      { method: "not_a_command", params: {} },
    ] } });
    expect(failed.isError).toBe(true);
    expect(sceneSchema.parse(await engine.call("get_scene")).elements.find((element) => element.id === "shared-shape")?.x).toBe(10);

    const editsPath = join(directory, "edits.json");
    await writeFile(editsPath, JSON.stringify({ commands: [
      { method: "update_elements", params: { updates: [{ id: "shared-shape", fields: { x: 45 } }] } },
      { method: "create_elements", params: { elements: [{ id: "second-shape", type: "ellipse", x: 250, y: 20, width: 120, height: 100 }] } },
    ] }));
    const batch = await cli(["call", "batch", `@${editsPath}`]);
    expect(batch.exitCode).toBe(0);
    expect(sceneSchema.parse(await engine.call("get_scene")).elements.find((element) => element.id === "shared-shape")?.x).toBe(45);
    const undo = await mcp.callTool({ name: "undo", arguments: {} });
    expect(undo.isError).not.toBe(true);
    const undone = sceneSchema.parse(await engine.call("get_scene"));
    expect(undone.elements.find((element) => element.id === "shared-shape")?.x).toBe(10);
    expect(undone.elements.filter((element) => !element.isDeleted).some((element) => element.id === "second-shape")).toBe(false);
    expect((await cli(["save"])).exitCode).toBe(0);
    const saved = sceneSchema.parse(JSON.parse(await readFile(file, "utf8")));
    expect(saved.elements.some((element) => element.id === "shared-shape")).toBe(true);
    const exported = await cli(["export", '{"format":"svg","path":"relative.svg"}']);
    expect(exported.exitCode).toBe(0);
    expect(await readFile(join(directory, "relative.svg"), "utf8")).toContain("<svg");
  }, 30_000);

  test("CLI and MCP resize the same rotated shape with source anchors and shared undo", async () => {
    const shape = z.object({ id: z.string(), x: z.number(), y: z.number(), width: z.number(), height: z.number() });
    const scene = z.object({ elements: z.array(shape) });
    const read = async () => scene.parse(await engine.call("get_scene")).elements.find(element => element.id === "shared-size");
    const created = await cli(["create", JSON.stringify({ elements: [
      { id: "shared-size", type: "rectangle", x: 400, y: 250, width: 100, height: 60, angle: Math.PI / 2 },
    ] })]);
    expect(created.exitCode).toBe(0);
    const original = await read();
    const resized = await cli(["set_dimension", JSON.stringify({ ids: ["shared-size"], property: "width", value: 200 })]);
    expect(resized.exitCode).toBe(0);
    const wider = await read();
    expect(wider).toEqual({ id: "shared-size", x: 350, y: 300, width: 200, height: 60 });
    expect((await mcp.callTool({ name: "set_dimension", arguments: { ids: ["shared-size"], property: "height", value: 120 } })).isError).not.toBe(true);
    expect(await read()).toEqual({ id: "shared-size", x: 320, y: 270, width: 200, height: 120 });
    expect((await mcp.callTool({ name: "undo", arguments: {} })).isError).not.toBe(true);
    expect(await read()).toEqual(wider);
    expect((await cli(["undo"])).exitCode).toBe(0);
    expect(await read()).toEqual(original);
  }, 30_000);

  test("CLI and MCP insert image lists relative to their caller and share one undo", async () => {
    await writeFile(join(directory, "one.png"), createNativeCanvas(8, 16).toBuffer("image/png"));
    const placed = await cli(["add_images", JSON.stringify({ paths: ["one.png", "one.png"], x: 400, y: 300 })]);
    expect(placed.exitCode).toBe(0);
    const result = z.object({ ids: z.array(z.string()).length(2), warnings: z.array(z.string()).length(0) }).parse(JSON.parse(placed.stdout));
    const observed = sceneSchema.parse((await mcp.callTool({ name: "get_scene", arguments: {} })).structuredContent);
    expect(result.ids.every(id => observed.elements.some(element => element.id === id && !element.isDeleted))).toBe(true);
    expect((await mcp.callTool({ name: "undo", arguments: {} })).isError).not.toBe(true);
    expect(sceneSchema.parse(await engine.call("get_scene")).elements.filter(element => !element.isDeleted).some(element => result.ids.includes(element.id))).toBe(false);
    const partial = await mcp.callTool({ name: "add_images", arguments: { paths: ["missing.png", "one.png"], x: 500, y: 300 } });
    expect(partial.isError).not.toBe(true);
    const inserted = z.object({ ids: z.array(z.string()).length(1), warnings: z.array(z.string()).length(1) }).parse(partial.structuredContent);
    expect(inserted.warnings[0]).toContain(join(directory, "missing.png"));
    expect((await cli(["undo"])).exitCode).toBe(0);
    expect(sceneSchema.parse(await engine.call("get_scene")).elements.filter(element => !element.isDeleted).some(element => inserted.ids.includes(element.id))).toBe(false);
  });

  test("MCP advertises authoritative command schemas and returns visible PNG", async () => {
    const manifest = z.object({ commands: z.array(ToolSchema) }).parse(await engine.call("commands"));
    const listed = await mcp.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual(manifest.commands.map((command) => command.name).sort());
    for (const tool of listed.tools) {
      expect(tool.inputSchema).toEqual(manifest.commands.find((command) => command.name === tool.name)!.inputSchema);
    }
    const rendered = await mcp.callTool({ name: "export_file", arguments: { format: "png" } });
    expect(rendered.isError).not.toBe(true);
    const image = z.object({ type: z.literal("image"), mimeType: z.literal("image/png"), data: z.string() }).parse(
      z.array(z.unknown()).parse(rendered.content).find((item) => typeof item === "object" && item !== null && "type" in item && item.type === "image"),
    );
    expect(Buffer.from(image.data, "base64").subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(rendered.structuredContent).not.toHaveProperty("data");
  }, 30_000);

  test("CLI rejects malformed input and document mismatch without editing", async () => {
    const before = stateSchema.parse(await engine.call("get_state"));
    const malformed = await cli(["create", "[]"]);
    expect(malformed.exitCode).toBe(1);
    expect(malformed.stdout).toBe("");
    expect(malformed.stderr).toContain("JSON object");
    const unknown = await cli(["call", "not_a_command"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain("not_a_command");
    const wrongFile = await cli(["--file", join(directory, "different.excalidraw"), "scene"]);
    expect(wrongFile.exitCode).toBe(1);
    expect(wrongFile.stderr).toContain("owns");
    expect(stateSchema.parse(await engine.call("get_state")).revision).toBe(before.revision);
  }, 30_000);

  test("local links validate their document and select elements or group members before launching", async () => {
    const executable = join(directory, "native-fixture");
    const record = join(directory, "native-launch.json");
    await writeFile(executable, `#!${process.execPath}\nif(Bun.argv.includes('--engine-identity'))console.log(${JSON.stringify(JSON.stringify({ engineIdentity: runtimeIdentity, executionOrigin }))});else await Bun.write(process.env.CUTBOARD_LAUNCH_RECORD, JSON.stringify(Bun.argv.slice(2)));\n`);
    await chmod(executable, 0o700);
    const environment = { CUTBOARD_BINARY: executable, CUTBOARD_LAUNCH_RECORD: record };
    const link = (type: string, id: string, document = file) => `cutboard-native://element?${new URLSearchParams({ document, id, type })}`;
    await engine.call("create_elements", { elements: [
      { id: "link-one", type: "rectangle", x: 50, y: 50, width: 100, height: 80, groupIds: ["linked-group"] },
      { id: "link-two", type: "ellipse", x: 250, y: 50, width: 100, height: 80, groupIds: ["linked-group"] },
    ] });
    const opened = await cli([link("element", "link-one")], undefined, environment);
    if (opened.exitCode !== 0) throw new Error(opened.stderr);
    expect(opened.exitCode).toBe(0);
    expect(opened.stderr).toBe("");
    for (let attempt = 0; attempt < 50 && !(await Bun.file(record).exists()); attempt++) await Bun.sleep(20);
    expect(JSON.parse(await readFile(record, "utf8"))).toEqual(["--socket", socket, "--file", file]);
    expect(z.object({ ids: z.array(z.string()) }).parse(await engine.call("get_selection")).ids).toContain("link-one");
    const grouped = await cli([link("group", "linked-group")], undefined, environment);
    expect(grouped.exitCode).toBe(0);
    expect(z.object({ ids: z.array(z.string()) }).parse(await engine.call("get_selection")).ids.sort()).toEqual(["link-one", "link-two"]);

    const before = stateSchema.parse(await engine.call("ping"));
    for (const invalid of [link("element", "missing"), link("group", "missing"), link("element", "link-one", "relative.excalidraw"), `${link("element", "link-one")}&id=other`, link("unexpected", "link-one"), "https://element?document=/tmp/file&id=a&type=element", "cutboard-native://other?document=/tmp/file&id=a&type=element", link("element", "link-one", join(directory, "another.excalidraw"))]) {
      const rejected = await cli([invalid], undefined, environment);
      expect(rejected.exitCode).toBe(1);
      expect(rejected.stderr).not.toBe("");
    }
    expect(stateSchema.parse(await engine.call("ping")).revision).toBe(before.revision);
  }, 30_000);

  test("file association URLs decode spaces, launch the exact document, and reject remote or mismatched files", async () => {
    const drawing = join(directory, "Drawing with spaces.excalidraw"), otherSocket = join(directory, "file-uri.sock");
    const executable = join(directory, "file-uri-fixture"), record = join(directory, "file-uri-launch.json");
    await writeFile(drawing, JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }));
    await writeFile(executable, `#!${process.execPath}\nif(Bun.argv.includes('--engine-identity'))console.log(${JSON.stringify(JSON.stringify({ engineIdentity: runtimeIdentity, executionOrigin }))});else await Bun.write(process.env.CUTBOARD_LAUNCH_RECORD, JSON.stringify(Bun.argv.slice(2)));\n`);
    await chmod(executable, 0o700);
    const environment = { CUTBOARD_BINARY: executable, CUTBOARD_LAUNCH_RECORD: record };
    const launched = await cli(["--socket", otherSocket, "--file", drawing, "serve"]);
    if (launched.exitCode !== 0) throw new Error(launched.stderr);
    const client = await EngineClient.connect({ socket: otherSocket, file: drawing, start: false });
    const pid = stateSchema.parse(await client.call("ping")).enginePid;
    try {
      const uri = pathToFileURL(drawing).href;
      const opened = await cli(["--socket", otherSocket, "--file", drawing, uri], undefined, environment);
      if (opened.exitCode !== 0) throw new Error(opened.stderr);
      for (let attempt = 0; attempt < 50 && !(await Bun.file(record).exists()); attempt++) await Bun.sleep(20);
      expect(JSON.parse(await readFile(record, "utf8"))).toEqual(["--socket", otherSocket, "--file", drawing]);
      const before = stateSchema.parse(await engine.call("ping")).revision;
      for (const invalid of [uri, uri.replace("file:///", "file://remote.invalid/"), `${uri}?download=1`, `${uri}#element`, "file:///tmp/a%00.excalidraw"]) {
        const rejected = await cli([invalid], undefined, environment);
        expect(rejected.exitCode).toBe(1); expect(rejected.stderr).not.toBe("");
      }
      expect(stateSchema.parse(await engine.call("ping")).revision).toBe(before);
    } finally { client.close(); process.kill(pid, "SIGTERM"); }
  }, 30_000);
});
