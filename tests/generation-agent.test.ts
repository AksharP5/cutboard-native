import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { EngineClient, RemoteError, projectRoot } from "../agent/client";
import { serializeDocument } from "../engine/files";
import { commandManifest, parseParams } from "../engine/protocol";
import { newElement, newMagicFrameElement } from "../engine/upstream";

const jobSchema = z.object({ jobId: z.string(), frameId: z.string(), iframeId: z.string(), owned: z.boolean() });
const jobsSchema = z.object({ jobs: z.array(jobSchema) });
const contextSchema = z.object({ jobId: z.string(), iframe: z.object({ id: z.string() }),
  frame: z.object({ id: z.string() }), children: z.array(z.object({ id: z.string() })) });
const documentSchema = z.object({ elements: z.array(z.unknown()), appState: z.unknown(), files: z.unknown() });
const sceneSchema = z.object({ elements: z.array(z.object({ id: z.string(), type: z.string(), isDeleted: z.boolean(),
  customData: z.record(z.string(), z.unknown()).optional() })) });
const responseSchema = z.union([
  z.object({ id: z.number(), result: z.unknown() }),
  z.object({ id: z.number(), error: z.object({ code: z.string(), message: z.string() }) }),
]);

test("generation schemas preserve source empty-result handling and reject malformed Unicode or terminal data", () => {
  expect(parseParams("generation_partial", { jobId: "job", html: "" }).html).toBe("");
  expect(parseParams("generation_finish", { jobId: "job", result: { status: "done", html: "" } }).result)
    .toEqual({ status: "done", html: "" });
  expect(parseParams("generation_partial", { jobId: "job", html: "<html>日本😀" }).html).toBe("<html>日本😀");
  expect(() => parseParams("generation_partial", { jobId: "job", html: "\ud800" })).toThrow("valid Unicode");
  for (const result of [{ status: "done", html: "\udfff" }, { status: "error", message: "" },
    { status: "pending" }, { status: "done", html: "<html>", script: "unexpected" }]) {
    expect(() => parseParams("generation_finish", { jobId: "job", result })).toThrow();
  }
  const manifest = commandManifest();
  for (const name of ["generation_begin", "generation_partial", "generation_finish", "generation_cancel", "generation_claim", "get_generations"]) {
    expect(manifest.find(command => command.name === name)?.description).not.toBe(name.replaceAll("_", " "));
  }
});

describe("persistent agent diagram generation", () => {
  let directory: string, socket: string, file: string;
  let environment: Record<string, string>;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let inspector: EngineClient, mcp: Client;
  const rpcProcesses: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>[] = [];
  const scene = async () => sceneSchema.parse(await inspector.call("get_scene"));
  const generations = async () => jobsSchema.parse(await inspector.call("get_generations"));

  function startRpc() {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file,
      "--no-start", "rpc"], { cwd: directory, env: environment, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    rpcProcesses.push(child);
    const chunks = async function* () {
      const reader = child.stdout.getReader();
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return;
          yield chunk.value;
        }
      } finally { reader.releaseLock(); }
    };
    const lines = createInterface({ input: Readable.from(chunks()) })[Symbol.asyncIterator]();
    let sequence = 0;
    return {
      async call(method: string, params: Record<string, unknown> = {}) {
        const id = ++sequence;
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); child.stdin.flush();
        const line = await lines.next();
        if (line.done) throw new Error(`Generation RPC process ended: ${await new Response(child.stderr).text()}`);
        const reply = responseSchema.parse(JSON.parse(line.value));
        expect(reply.id).toBe(id);
        if ("error" in reply) throw new RemoteError(reply.error.code, reply.error.message);
        return reply.result;
      },
      async close() {
        child.stdin.end();
        expect(await child.exited).toBe(0);
        expect(await new Response(child.stderr).text()).toBe("");
      },
    };
  }

  async function waitForCancellation(jobId: string, iframeId: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const jobs = await generations();
      if (!jobs.jobs.some(job => job.jobId === jobId)) {
        expect((await scene()).elements.find(element => element.id === iframeId)?.customData?.generationData)
          .toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
        return;
      }
      await Bun.sleep(10);
    }
    throw new Error("Disconnected generation owner did not release its job");
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cutboard-generation-agent-"));
    socket = join(directory, "engine.sock"); file = join(directory, "drawing.excalidraw");
    environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
    const frame = { ...newMagicFrameElement({ x: 100, y: 100, width: 300, height: 200 }), id: "source-frame" };
    const child = { ...newElement({ type: "rectangle", x: 120, y: 120, width: 100, height: 70, frameId: frame.id }), id: "source-shape" };
    await writeFile(file, serializeDocument([child, frame], {}, {}));
    const childProcess = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket,
      "--file", file, "--no-autosave"], { cwd: directory, env: environment, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    daemon = childProcess;
    for (let attempt = 0; attempt < 200; attempt++) {
      const connected = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (connected) { inspector = connected; break; }
      if (childProcess.exitCode !== null) throw new Error(await new Response(childProcess.stderr).text());
      await Bun.sleep(25);
    }
    if (!inspector) throw new Error("Generation fixture engine did not start");
    mcp = new Client({ name: "cutboard-generation-agent-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory, env: environment, stderr: "pipe" }));
  }, 15_000);

  afterAll(async () => {
    await mcp?.close(); inspector?.close();
    for (const child of rpcProcesses) {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
    if (daemon && daemon.exitCode === null) {
      daemon.kill("SIGTERM");
      const kill = setTimeout(() => daemon?.kill("SIGKILL"), 1500);
      await daemon.exited; clearTimeout(kill);
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("CLI RPC owns streamed source generation while partial HTML stays out of canonical content", async () => {
    const rpc = startRpc();
    const context = contextSchema.parse(await rpc.call("generation_begin", { frameId: "source-frame" }));
    expect(context.frame.id).toBe("source-frame"); expect(context.children.map(child => child.id)).toEqual(["source-shape"]);
    expect(jobsSchema.parse(await rpc.call("get_generations")).jobs).toEqual([
      { jobId: context.jobId, frameId: "source-frame", iframeId: context.iframe.id, owned: true },
    ]);
    expect((await generations()).jobs[0]?.owned).toBe(false);
    const canonical = documentSchema.parse(await inspector.call("get_scene"));
    await expect(inspector.call("generation_partial", { jobId: context.jobId, html: "<html>Foreign" }))
      .rejects.toMatchObject({ code: "BUSY" });
    expect(await rpc.call("generation_partial", { jobId: context.jobId, html: "<html><body>" }))
      .toMatchObject({ iframeId: context.iframe.id, changed: true, stream: { sequence: 1, html: "<html><body>" } });
    await rpc.call("generation_partial", { jobId: context.jobId, html: "<html><body>日本😀" });
    expect(documentSchema.parse(await inspector.call("get_scene"))).toEqual(canonical);
    const html = "<!DOCTYPE html><html><body><button>日本😀</button></body></html>";
    const finished = await rpc.call("generation_finish", { jobId: context.jobId, result: { status: "done", html: `Generated page:\n${html}\nEnd` } });
    expect(finished).toMatchObject({ jobId: context.jobId, iframeId: context.iframe.id, data: { status: "done", html } });
    expect((await scene()).elements.find(element => element.id === context.iframe.id)?.customData?.generationData).toEqual({ status: "done", html });
    expect((await generations()).jobs).toEqual([]);
    await expect(rpc.call("generation_finish", { jobId: context.jobId, result: { status: "done", html: "Late overwrite" } }))
      .rejects.toMatchObject({ code: "GENERATION_STALE" });

    const cancelled = contextSchema.parse(await rpc.call("generation_begin", { frameId: "source-frame" }));
    await rpc.call("generation_cancel", { jobId: cancelled.jobId });
    expect((await scene()).elements.find(element => element.id === cancelled.iframe.id)?.customData?.generationData)
      .toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
    const failed = contextSchema.parse(await rpc.call("generation_begin", { frameId: "source-frame" }));
    expect(await rpc.call("generation_finish", { jobId: failed.jobId, result: { status: "error", message: "Local provider unavailable" } }))
      .toMatchObject({ data: { status: "error", code: "ERR_OAI", message: "Local provider unavailable" } });
    await rpc.close();
  }, 15_000);

  test("MCP claims a CLI job, survives its old owner's EOF, and releases its own pending work on disconnect", async () => {
    const tools = await mcp.listTools();
    for (const name of ["generation_begin", "generation_partial", "generation_finish", "generation_cancel", "generation_claim", "get_generations"]) {
      expect(tools.tools.some(tool => tool.name === name)).toBe(true);
    }
    const rpc = startRpc();
    const context = contextSchema.parse(await rpc.call("generation_begin", { frameId: "source-frame" }));
    const foreign = await mcp.callTool({ name: "generation_partial", arguments: { jobId: context.jobId, html: "<html>Foreign" } });
    expect(foreign.isError).toBe(true); expect(JSON.stringify(foreign.content)).toContain("BUSY");
    const claimed = await mcp.callTool({ name: "generation_claim", arguments: { jobId: context.jobId } });
    expect(claimed.isError).not.toBe(true);
    expect(claimed.structuredContent).toMatchObject({ jobId: context.jobId, owned: true });
    await expect(rpc.call("generation_cancel", { jobId: context.jobId })).rejects.toMatchObject({ code: "BUSY" });
    await rpc.close();
    const html = "<html><body>Claimed local output</body></html>";
    const partial = await mcp.callTool({ name: "generation_partial", arguments: { jobId: context.jobId, html: "<html>" } });
    expect(partial.isError).not.toBe(true);
    const finished = await mcp.callTool({ name: "generation_finish", arguments: { jobId: context.jobId, result: { status: "done", html } } });
    expect(finished.isError).not.toBe(true); expect(finished.structuredContent).toMatchObject({ data: { status: "done", html } });

    const pending = await mcp.callTool({ name: "generation_begin", arguments: { frameId: "source-frame" } });
    expect(pending.isError).not.toBe(true);
    const abandoned = contextSchema.parse(pending.structuredContent);
    await mcp.close();
    await waitForCancellation(abandoned.jobId, abandoned.iframe.id);
    const disconnected = startRpc();
    const orphan = contextSchema.parse(await disconnected.call("generation_begin", { frameId: "source-frame" }));
    await disconnected.close();
    await waitForCancellation(orphan.jobId, orphan.iframe.id);
  }, 15_000);
});
