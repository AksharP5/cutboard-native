import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { EngineClient, projectRoot, RemoteError } from "../agent/client";
import { commandManifest, parseParams } from "../engine/protocol";

const rectangle = [[40, 40], [90, 40], [140, 40], [190, 40], [240, 40], [240, 90], [240, 140], [240, 190], [190, 190], [140, 190], [90, 190], [40, 190], [40, 140], [40, 90], [40, 40]] as const;
const element = z.object({ id: z.string(), type: z.string(), x: z.number(), y: z.number(), width: z.number(), height: z.number(), isDeleted: z.boolean().optional() });
const sceneSchema = z.object({ revision: z.number(), elements: z.array(element) });
const stateSchema = z.object({ revision: z.number(), dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(),
  ui: z.object({ drawShapeActive: z.boolean().optional(), multiElementId: z.string().optional(), scrollX: z.number(), scrollY: z.number() }),
  layers: z.array(z.object({ id: z.string() })) });
const replySchema = z.union([
  z.object({ id: z.number(), result: z.unknown() }),
  z.object({ id: z.number(), error: z.object({ code: z.string(), message: z.string() }) }),
]);

test("public canvas input derives native event defaults and validation while keeping host-only messages private", () => {
  for (const event of [
    { type: "pointer", phase: "move", x: -20, y: 15, pressure: 0.5, shift: true },
    { type: "pointer_moves", moves: [{ x: -20, y: 15, pressure: 0.5, timeStamp: 100 }] },
    { type: "key", key: "z", ctrl: true },
    { type: "scroll", deltaY: 20 },
  ] as const) {
    const { type, ...params } = event;
    const parsed = parseParams("canvas_input", { event, expectedRevision: 3 });
    const { type: parsedType, ...input } = parsed.event;
    expect(parsedType).toBe(type); expect(input).toEqual(parseParams(`ui.${type}`, params));
    expect(parsed.expectedRevision).toBe(3);
  }
  for (const event of [
    { type: "pointer", phase: "move", x: Infinity, y: 0 },
    { type: "pointer", phase: "down", x: 0, y: 0, pressure: 2 },
    { type: "pointer_moves", moves: [{ x: 0, y: 0 }, { x: 1, y: Infinity }] },
    { type: "pointer_moves", moves: [] },
    { type: "key", key: "r", phase: "move" },
    { type: "scroll", zoom: 0.01 },
  ] as const) {
    const { type, ...params } = event;
    expect(() => parseParams("canvas_input", { event })).toThrow();
    expect(() => parseParams(`ui.${type}`, params)).toThrow();
  }
  expect(() => parseParams("canvas_input", { event: { type: "cursor_hint", phase: "down" } })).toThrow();
  const commands = commandManifest();
  expect(commands.find(command => command.name === "canvas_input")).toMatchObject({ inputSchema: { type: "object" } });
  expect(commands.some(command => command.name.startsWith("ui."))).toBe(false);
});

describe("persistent CLI and MCP canvas input", () => {
  let directory: string, socket: string, file: string;
  let environment: Record<string, string>;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let inspector: EngineClient, mcp: Client;
  const processes: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">>[] = [];
  const scene = async () => sceneSchema.parse(await inspector.call("get_scene"));
  const state = async () => stateSchema.parse(await inspector.call("get_state"));
  const saved = async () => z.object({ elements: z.array(element) }).parse(await Bun.file(file).json()).elements.filter(element => !element.isDeleted);
  const tool = async (name: string, arguments_: Record<string, unknown> = {}) => {
    const result = await mcp.callTool({ name, arguments: arguments_ });
    if (result.isError) throw new Error(JSON.stringify(result.content));
    return result.structuredContent;
  };

  function startRpc() {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "rpc"],
      { cwd: directory, env: environment, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    processes.push(child);
    const reader = child.stdout.getReader(), decoder = new TextDecoder();
    let buffer = "", sequence = 0;
    return {
      async call(method: string, params: Record<string, unknown> = {}) {
        const id = ++sequence;
        child.stdin.write(`${JSON.stringify({ id, method, params })}\n`); child.stdin.flush();
        while (!buffer.includes("\n")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`Canvas RPC ended: ${await new Response(child.stderr).text()}`);
          buffer += decoder.decode(chunk.value, { stream: true });
        }
        const end = buffer.indexOf("\n"), reply = replySchema.parse(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1); expect(reply.id).toBe(id);
        if ("error" in reply) throw new RemoteError(reply.error.code, reply.error.message);
        return reply.result;
      },
      async close() {
        child.stdin.end(); expect(await child.exited).toBe(0);
        expect(await new Response(child.stderr).text()).toBe(""); reader.releaseLock();
      },
    };
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cutboard-canvas-input-"));
    socket = join(directory, "engine.sock"); file = join(directory, "data", "cutboard-native", "Untitled.excalidraw");
    environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_CACHE_HOME: join(directory, "cache"), XDG_RUNTIME_DIR: join(directory, "run") };
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }));
    const child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file],
      { cwd: directory, env: environment, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    daemon = child;
    for (let attempt = 0; attempt < 200; attempt++) {
      const connected = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (connected) { inspector = connected; break; }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
      await Bun.sleep(25);
    }
    if (!inspector) throw new Error("Canvas fixture engine did not start");
    mcp = new Client({ name: "cutboard-canvas-input-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory, env: environment, stderr: "pipe" }));
  }, 15_000);

  afterAll(async () => {
    await mcp?.close(); inspector?.close();
    for (const child of processes) { if (child.exitCode === null) child.kill(); await child.exited; }
    if (daemon && daemon.exitCode === null) {
      daemon.kill("SIGTERM"); const kill = setTimeout(() => daemon?.kill("SIGKILL"), 1500);
      await daemon.exited; clearTimeout(kill);
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("MCP draws source previews and CLI shares owned gestures, autosave and one-step history", async () => {
    const advertised = (await mcp.listTools()).tools;
    expect(advertised.find(tool => tool.name === "canvas_input")?.inputSchema).toMatchObject({ type: "object", properties: { event: { oneOf: expect.any(Array) } } });
    expect(advertised.some(tool => tool.name.startsWith("ui."))).toBe(false);
    await tool("set_tool", { tool: "autoshape" });
    await tool("canvas_input", { event: { type: "pointer", phase: "down", x: 40, y: 40 } });
    for (const [x, y] of rectangle.slice(1)) await tool("canvas_input", { event: { type: "pointer", phase: "move", x, y } });
    expect((await scene()).elements).toEqual([]); expect(await saved()).toEqual([]);
    const pending = await state();
    expect(pending).toMatchObject({ dirty: false, canUndo: false, ui: { drawShapeActive: true } });
    expect(pending.layers).toHaveLength(2);
    const stale = await mcp.callTool({ name: "canvas_input", arguments: { event: { type: "pointer", phase: "move", x: 50, y: 50 }, expectedRevision: pending.revision - 1 } });
    expect(stale.isError).toBe(true); expect(JSON.stringify(stale.content)).toContain("REVISION_CONFLICT");
    expect((await state()).revision).toBe(pending.revision);
    expect(await tool("canvas_input", { event: { type: "key", key: "z", ctrl: true }, expectedRevision: pending.revision }))
      .toMatchObject({ handled: false, revision: pending.revision });
    await tool("canvas_input", { event: { type: "pointer", phase: "up", x: 40, y: 40 } });
    expect((await scene()).elements).toMatchObject([{ type: "rectangle", x: 40, y: 40, width: 200, height: 150 }]);
    expect(await saved()).toHaveLength(1); expect((await state()).dirty).toBe(false);
    await tool("undo"); expect((await scene()).elements).toEqual([]);
    expect(await tool("undo")).toMatchObject({ changed: false }); await tool("redo");

    const rpc = startRpc();
    await rpc.call("set_tool", { tool: "autoshape" });
    for (const [index, [x, y]] of [[600, 100], [610, 105], [620, 100]].entries()) {
      await rpc.call("canvas_input", { event: { type: "pointer", phase: index === 0 ? "down" : "move", x, y } });
    }
    expect((await scene()).elements).toHaveLength(1); expect(await saved()).toHaveLength(1);
    expect(await rpc.call("canvas_input", { event: { type: "key", key: "h" } })).toMatchObject({ tool: "hand" });
    expect((await state()).ui.drawShapeActive).toBe(false);
    await rpc.call("set_tool", { tool: "rectangle" });
    await rpc.call("canvas_input", { event: { type: "pointer", phase: "down", x: 400, y: 300 } });
    await rpc.call("canvas_input", { event: { type: "pointer", phase: "move", x: 480, y: 360 } });
    expect(await saved()).toHaveLength(1);
    expect((await scene()).elements).toHaveLength(2); expect((await state()).dirty).toBe(true);
    expect(await saved()).toHaveLength(1);
    const foreign = await mcp.callTool({ name: "canvas_input", arguments: { event: { type: "pointer", phase: "up", x: 480, y: 360 } } });
    expect(foreign.isError).toBe(true); expect(JSON.stringify(foreign.content)).toContain("BUSY");
    await rpc.call("canvas_input", { event: { type: "pointer", phase: "up", x: 480, y: 360 } });
    expect(await saved()).toHaveLength(2); expect((await state()).dirty).toBe(false);
    await tool("undo"); expect((await scene()).elements).toHaveLength(1); await tool("redo");

    await rpc.call("set_tool", { tool: "line" });
    for (const phase of ["down", "up"]) await rpc.call("canvas_input", { event: { type: "pointer", phase, x: 700, y: 400 } });
    for (const phase of ["move", "down", "up"]) await rpc.call("canvas_input", { event: { type: "pointer", phase, x: 800, y: 400 } });
    expect((await state()).ui.multiElementId).toBeTruthy();
    expect((await scene()).elements).toHaveLength(3); expect(await saved()).toHaveLength(2);
    await rpc.call("finalize"); expect(await saved()).toHaveLength(3);
    await tool("undo"); expect((await scene()).elements).toHaveLength(2);

    await rpc.call("set_tool", { tool: "autoshape" });
    for (const [index, [x, y]] of [[700, 100], [750, 100], [800, 100], [850, 100]].entries()) {
      await rpc.call("canvas_input", { event: { type: "pointer", phase: index === 0 ? "down" : "move", x, y } });
    }
    expect((await scene()).elements).toHaveLength(2);
    await rpc.close();
    for (let attempt = 0; attempt < 100 && (await state()).ui.drawShapeActive; attempt++) await Bun.sleep(10);
    expect((await state()).ui.drawShapeActive).toBe(false);
    expect((await scene()).elements.map(element => element.type)).toEqual(["rectangle", "rectangle", "line"]);
    expect(await saved()).toHaveLength(3);
    await tool("undo"); expect((await scene()).elements).toHaveLength(2);
    const beforeScroll = await scene();
    await tool("canvas_input", { event: { type: "scroll", deltaX: 30, deltaY: -20 } });
    expect((await state()).ui).toMatchObject({ scrollX: -30, scrollY: 20 });
    expect((await scene()).elements).toEqual(beforeScroll.elements);
    expect((await state()).canRedo).toBe(true);
  }, 15_000);

  test("CLI batches free draw samples while MCP observes the same stroke and one-step history", async () => {
    const before = (await scene()).elements.map(element => element.id);
    const rpc = startRpc();
    await rpc.call("set_tool", { tool: "freedraw" });
    await rpc.call("canvas_input", { event: { type: "pointer", phase: "down", x: 300, y: 300, pressure: .2 } });
    const moves = Array.from({ length: 64 }, (_, index) => ({ x: 301 + index, y: 300 + index % 5, pressure: (index % 9 + 1) / 10, timeStamp: index }));
    const foreign = await mcp.callTool({ name: "canvas_input", arguments: { event: { type: "pointer_moves", moves } } });
    expect(foreign.isError).toBe(true);
    expect(JSON.stringify(foreign.content)).toContain("BUSY");
    await rpc.call("canvas_input", { event: { type: "pointer_moves", moves } });
    const during = await tool("get_scene");
    const stroke = z.object({ elements: z.array(z.object({ id: z.string(), type: z.string(), points: z.array(z.tuple([z.number(), z.number()])).optional(), pressures: z.array(z.number()).optional() })) })
      .parse(during).elements.find(element => element.type === "freedraw");
    assert(stroke?.points && stroke.pressures);
    expect(stroke.points.slice(1)).toEqual(moves.map(move => [move.x - 300, move.y - 300]));
    expect(stroke.pressures.slice(1)).toEqual(moves.map(move => move.pressure));
    await rpc.call("canvas_input", { event: { type: "pointer", phase: "up", ...moves.at(-1)! } });
    await rpc.close();
    expect((await scene()).elements.map(element => element.id)).toEqual([...before, stroke.id]);
    await tool("undo");
    expect((await scene()).elements.map(element => element.id)).toEqual(before);
    await tool("redo");
    expect((await scene()).elements.map(element => element.id)).toEqual([...before, stroke.id]);
  });

});
