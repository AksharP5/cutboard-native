import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client.ts";

const responseSchema = z.object({
  id: z.union([z.string(), z.number(), z.null()]), result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});
const sceneSchema = z.object({ elements: z.array(z.object({ id: z.string(), x: z.number(), originalText: z.string().optional(), isDeleted: z.boolean() })) });

async function withRpc(run: (fixture: {
  file: string; started: string; terminated: string;
  send: (id: string | number, method: string, params?: Record<string, unknown>) => void;
  write: (line: string) => void;
  read: () => Promise<z.infer<typeof responseSchema>>;
  finish: () => Promise<number>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-rpc-"));
  const socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  const codex = join(directory, "codex-fixture"), started = join(directory, "started"), terminated = join(directory, "terminated");
  await writeFile(codex, `#!${process.execPath}
process.on("SIGTERM", () => { void Bun.write(process.env.CUTBOARD_RPC_TERMINATED, "terminated").then(() => process.exit(0)); });
await Bun.write(process.env.CUTBOARD_RPC_STARTED, String(process.pid));
setInterval(() => {}, 1000);
`, { mode: 0o700 });
  const environment = {
    ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"),
    CODEX_BIN: codex, CUTBOARD_RPC_STARTED: started, CUTBOARD_RPC_TERMINATED: terminated,
  };
  const daemon = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { cwd: directory, env: environment, stdout: "ignore", stderr: "pipe" });
  let inspector: EngineClient | undefined;
  let child: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">> | undefined;
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      inspector = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (inspector) break;
      if (daemon.exitCode !== null) throw new Error(await new Response(daemon.stderr).text());
      await Bun.sleep(20);
    }
    if (!inspector) throw new Error("RPC fixture daemon did not start");
    const rpc = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "rpc"], { cwd: directory, env: environment, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    child = rpc;
    const chunks = async function* () {
      const reader = rpc.stdout.getReader();
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return;
          yield chunk.value;
        }
      } finally { reader.releaseLock(); }
    };
    const lines = createInterface({ input: Readable.from(chunks()) })[Symbol.asyncIterator]();
    const write = (line: string) => { rpc.stdin.write(`${line}\n`); rpc.stdin.flush(); };
    const read = async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const next = await Promise.race([lines.next(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("CLI RPC response timed out")), 10_000); })]);
        if (next.done) throw new Error(`CLI RPC ended unexpectedly: ${await new Response(rpc.stderr).text()}`);
        return responseSchema.parse(JSON.parse(next.value));
      } finally { clearTimeout(timeout); }
    };
    await run({ file, started, terminated, write, read,
      send: (id, method, params = {}) => write(JSON.stringify({ id, method, params })),
      finish: async () => { rpc.stdin.end(); const code = await rpc.exited; expect(await new Response(rpc.stderr).text()).toBe(""); return code; },
    });
  } finally {
    inspector?.close();
    if (child?.exitCode === null) child.kill();
    if (child) await child.exited;
    daemon.kill(); await daemon.exited;
    await rm(directory, { recursive: true, force: true });
  }
}

test("one CLI RPC process owns text and pointer edits, recovers from errors, and drains accepted requests at EOF", () => withRpc(async ({ send, read, write, finish, file }) => {
  const call = async (id: string | number, method: string, params: Record<string, unknown> = {}) => {
    send(id, method, params); const response = await read();
    expect(response.id).toBe(id); expect(response.error).toBeUndefined(); return response.result;
  };
  await call("rectangle", "create_elements", { elements: [{ id: "rectangle", type: "rectangle", x: 10, y: 10, width: 100, height: 100, backgroundColor: "#ffffff", fillStyle: "solid" }] });
  const start = z.object({ sessionId: z.string() }).parse(await call("begin", "begin_text_edit", { x: 250, y: 200 }));
  await call("type", "update_text", { sessionId: start.sessionId, text: "RPC draft" });
  await call("finish", "finish_text_edit", { sessionId: start.sessionId });
  await call("down", "ui.pointer", { phase: "down", x: 30, y: 30 });
  await call("move", "ui.pointer", { phase: "move", x: 130, y: 30 });
  await call("up", "ui.pointer", { phase: "up", x: 130, y: 30 });
  const scene = sceneSchema.parse(await call("scene", "get_scene"));
  expect(scene.elements.find(element => element.id === "rectangle")?.x).toBe(110);
  expect(scene.elements.find(element => element.originalText === "RPC draft")).toBeDefined();
  await call("undo", "undo");
  expect(sceneSchema.parse(await call("undone", "get_scene")).elements.find(element => element.id === "rectangle")?.x).toBe(10);

  write("{"); send("unknown", "missing_command"); send(0, "get_scene");
  const responses = [await read(), await read(), await read()];
  expect(responses.find(response => response.id === null)?.error?.code).toBe("INVALID_REQUEST");
  expect(responses.find(response => response.id === "unknown")?.error?.code).toBe("METHOD_NOT_FOUND");
  expect(sceneSchema.parse(responses.find(response => response.id === 0)?.result).elements.some(element => element.originalText === "RPC draft")).toBe(true);

  send("last", "create_elements", { elements: [{ id: "last", type: "ellipse", x: 400, y: 300, width: 100, height: 100 }] });
  send("save", "save");
  const finished = finish();
  expect((await read()).id).toBe("last"); expect((await read()).id).toBe("save");
  expect(await finished).toBe(0);
  expect(sceneSchema.parse(JSON.parse(await readFile(file, "utf8"))).elements.filter(element => !element.isDeleted).map(element => element.id)).toContain("last");
}), 30_000);

test("CLI RPC can read and cancel a pending asset search through the same connection", () => withRpc(async ({ send, read, started, terminated, finish }) => {
  send("search", "asset_search", { query: "Controlled fixture", kind: "image", research: true, jobId: "rpc-search" });
  for (let attempt = 0; attempt < 200 && !await Bun.file(started).exists(); attempt++) await Bun.sleep(20);
  const pid = Number(await readFile(started, "utf8"));
  send("read", "get_scene");
  expect(await read()).toMatchObject({ id: "read", result: { elements: [] } });
  expect(await Bun.file(terminated).exists()).toBe(false);
  send("cancel", "asset_cancel", { jobId: "rpc-search" });
  const finished = finish(), responses = [await read(), await read()];
  expect(responses.find(response => response.id === "cancel")?.result).toEqual({ jobId: "rpc-search", cancelled: true });
  expect(responses.find(response => response.id === "search")?.error?.message).toContain("cancelled");
  expect(await finished).toBe(0);
  expect(await readFile(terminated, "utf8")).toBe("terminated");
  expect(() => process.kill(pid, 0)).toThrow();
}), 30_000);
