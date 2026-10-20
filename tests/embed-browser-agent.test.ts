import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client";
import { browserColorChooserInputSchemas, browserDialogInputSchemas, browserDownloadInputSchemas, browserFileChooserInputSchemas, browserOperationSchema, browserOptionMenuInputSchemas, browserPopupInputSchemas, commandSchemas } from "../engine/protocol";
import { serializeDocument } from "../engine/files";
import { createNativeCanvas, newElement, newEmbeddableElement, newIframeElement } from "../engine/upstream";

const browserRequest = z.object({ event: z.literal("browser-request"), requestId: z.uuid(), hostToken: z.uuid(),
  method: z.union([browserOperationSchema, z.literal("audio"), z.templateLiteral(["download_", z.object(browserDownloadInputSchemas).keyof()]),
    z.templateLiteral(["dialog_", z.object(browserDialogInputSchemas).keyof()]), z.templateLiteral(["popup_", z.object(browserPopupInputSchemas).keyof()]),
    z.templateLiteral(["file_chooser_", z.object(browserFileChooserInputSchemas).keyof()]),
    z.templateLiteral(["option_menu_", z.object(browserOptionMenuInputSchemas).keyof()]),
    z.templateLiteral(["color_chooser_", z.object(browserColorChooserInputSchemas).keyof()]),
    z.literal("popup_inspect"), z.literal("popup_screenshot")]), params: z.record(z.string(), z.unknown()) });
const stateSchema = z.object({ revision: z.number(), document: z.unknown(), dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(),
  ui: z.object({ activeEmbedId: z.string().nullable(), selectedIds: z.array(z.string()) }) });

function bounded<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The reverse browser host did not receive a response")), 5000);
    void promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function reverseHost(path: string) {
  const socket = createConnection(path);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  async function next() {
    const line = await bounded(lines.next());
    if (line.done) throw new Error("The reverse browser subscription closed");
    return JSON.parse(line.value) as unknown;
  }
  await once(socket, "connect");
  socket.write(`${JSON.stringify({ id: "host", method: "subscribe", params: { browserHost: true, incremental: true } })}\n`);
  z.object({ id: z.literal("host"), result: z.object({ revision: z.number() }) }).parse(await next());
  return {
    socket,
    async request() {
      while (true) {
        const message = await next();
        const request = browserRequest.safeParse(message);
        if (request.success) return request.data;
        if (message && typeof message === "object" && "error" in message) throw new Error(JSON.stringify(message));
      }
    },
  };
}

describe("agent requests to an attached native browser host", () => {
  let directory: string, socket: string, file: string;
  let daemon: ReturnType<typeof Bun.spawn> | undefined;
  let engine: EngineClient, completion: EngineClient, mcp: Client;
  let host: Awaited<ReturnType<typeof reverseHost>>;
  const hostSockets: Socket[] = [];
  let environment: Record<string, string>;
  const image = createNativeCanvas(1, 1).toBuffer("image/png").toString("base64");
  const screenshot = { format: "png", mimeType: "image/png", data: image, width: 1, height: 1 };

  async function cli(params: Record<string, unknown>, method = "embed_browser") {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file,
      "--no-start", "--json", "call", method, JSON.stringify(params)], {
      cwd: directory, env: environment, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, code };
  }
  const state = async () => stateSchema.parse(await engine.call("get_state"));
  async function respond(request: z.infer<typeof browserRequest>, result: unknown) {
    return completion.call("ui.browser_result", { requestId: request.requestId, hostToken: request.hostToken, result });
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cutboard-browser-agent-"));
    socket = join(directory, "engine.sock"); file = join(directory, "drawing.excalidraw");
    environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
    const generated = (id: string, status: "done" | "pending") => ({ ...newIframeElement({ type: "iframe", x: 10, y: 10, width: 200, height: 120,
      customData: { generationData: status === "done" ? { status, html: "<button>Local fixture</button><input>" } : { status } } }), id });
    const initial = z.object({ elements: z.array(z.unknown()) }).passthrough().parse(JSON.parse(serializeDocument([
      generated("ready", "done"), generated("other", "done"), generated("pending", "pending"),
      { ...generated("locked", "pending"), locked: true },
      { ...newEmbeddableElement({ type: "embeddable", x: 10, y: 350, width: 200, height: 120,
        link: "https://unapproved.example/page" }), id: "unapproved" },
      { ...newIframeElement({ type: "iframe", x: 10, y: 200, width: 200, height: 120,
        customData: { generationData: { status: "error", code: "ERR_PROVIDER", message: "Local generation failed" } } }), id: "error-page" },
      { ...newIframeElement({ type: "iframe", x: 250, y: 200, width: 200, height: 120 }), id: "missing-page" },
      { ...newElement({ type: "rectangle", x: 300, y: 10, width: 100, height: 80 }), id: "shape" }], {}, {})));
    initial.elements.push({ ...generated("deleted", "done"), isDeleted: true });
    await writeFile(file, JSON.stringify(initial));
    const child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file, "--no-autosave"],
      { cwd: projectRoot, env: environment, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    daemon = child;
    for (let attempt = 0; attempt < 200; attempt++) {
      const connected = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (connected) { engine = connected; break; }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
      await Bun.sleep(25);
    }
    if (!engine) throw new Error("The test document engine did not start");
    completion = await EngineClient.connect({ socket, file, start: false });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    mcp = new Client({ name: "cutboard-browser-agent-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory, env: environment, stderr: "pipe" }));
  }, 15_000);

  afterAll(async () => {
    await mcp?.close();
    for (const socket of hostSockets) socket.destroy();
    engine?.close(); completion?.close();
    if (daemon && daemon.exitCode === null) {
      daemon.kill("SIGTERM");
      const kill = setTimeout(() => daemon?.kill("SIGKILL"), 1500);
      await daemon.exited; clearTimeout(kill);
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("CLI and MCP discover typed browser inputs and return real reverse-host results without drawing edits", async () => {
    await engine.call("set_active_embed", { id: "ready" });
    const before = await state(), hash = Bun.hash(JSON.stringify(before.document));
    const tools = await mcp.listTools();
    const tool = tools.tools.find(tool => tool.name === "embed_browser");
    expect(tool).toBeDefined();
    const input = JSON.stringify(tool!.inputSchema.properties?.input);
    for (const field of ["phase", "clickCount", "deltaX", "deltaY", "key", "text", "ctrl", "meta", "action", "cursor", "offset", "count", "enabled"]) expect(input).toContain(`"${field}"`);
    expect(input).toContain('"additionalProperties":false');

    const cliPending = cli({ id: "ready", operation: "pointer", input: { phase: "down", x: 30.5, y: 40, button: "left" } });
    const down = await host.request();
    expect(down).toMatchObject({ method: "pointer", params: { id: "ready", phase: "down", x: 30.5, y: 40, button: "left" } });
    await expect(completion.call("ui.browser_result", { requestId: down.requestId, hostToken: randomUUID(), result: {} }))
      .rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(down, { handled: true, count: 1 });
    const cliResult = await cliPending;
    expect(cliResult.code).toBe(0); expect(cliResult.stderr).toBe("");
    expect(JSON.parse(cliResult.stdout)).toEqual({ handled: true, count: 1 });

    for (const [operation, input, result] of [
      ["pointer", { phase: "up", x: 30.5, y: 40 }, { handled: true }],
      ["key", { phase: "down", key: "Unidentified", text: "native input" }, { handled: true, text: "native input" }],
      ["ime", { action: "preedit", text: "日本😀", cursor: 4 }, { handled: true }],
      ["ime", { action: "commit", text: "日本語😀" }, { handled: true }],
      ["inspect", {}, { activeId: "ready", title: "Local fixture", count: 1 }],
    ] as const) {
      const pending = mcp.callTool({ name: "embed_browser", arguments: { id: "ready", operation, input } });
      const request = await host.request();
      expect(request).toMatchObject({ method: operation, params: { id: "ready", ...input } });
      await respond(request, result);
      const reply = await pending;
      expect(reply.isError).not.toBe(true); expect(reply.structuredContent).toEqual(result);
    }
    const capture = mcp.callTool({ name: "embed_browser", arguments: { id: "ready", operation: "screenshot" } });
    const request = await host.request(); expect(request.method).toBe("screenshot");
    await respond(request, screenshot);
    const reply = await capture;
    expect(reply.isError).not.toBe(true);
    const png = z.object({ type: z.literal("image"), data: z.string(), mimeType: z.literal("image/png") }).parse(
      z.array(z.unknown()).parse(reply.content).find(item => typeof item === "object" && item !== null && "type" in item && item.type === "image"));
    const bytes = Buffer.from(png.data, "base64");
    expect(bytes).toEqual(Buffer.from(image, "base64")); expect(bytes.readUInt32BE(16)).toBe(1); expect(bytes.readUInt32BE(20)).toBe(1);
    expect(reply.structuredContent).not.toHaveProperty("data");
    expect(await state()).toEqual(before);
    expect(Bun.hash(JSON.stringify((await state()).document))).toBe(hash);
  }, 15_000);

  test("CLI and MCP fullscreen controls require an active interactive target and preserve drawing history", async () => {
    await engine.call("set_active_embed", { id: null });
    const inactive = await state();
    await expect(engine.call("embed_browser", { id: "ready", operation: "fullscreen", input: { enabled: true } }))
      .rejects.toMatchObject({ code: "EMBED_NOT_ACTIVE" });
    await expect(engine.call("embed_browser", { id: "pending", operation: "fullscreen", input: { enabled: true } }))
      .rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
    expect(await state()).toEqual(inactive);

    await engine.call("set_active_embed", { id: "ready" });
    await engine.call("select", { ids: ["ready"] });
    const active = await state();
    for (const input of [undefined, {}, { enabled: "true" }, { enabled: 1 }, { enabled: null }, { enabled: true, script: "document.body.requestFullscreen()" }]) {
      await expect(engine.call("embed_browser", { id: "ready", operation: "fullscreen", ...(input === undefined ? {} : { input }) }))
        .rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    const entering = cli({ id: "ready", operation: "fullscreen", input: { enabled: true } });
    const enter = await host.request();
    expect(enter).toMatchObject({ method: "fullscreen", params: { id: "ready", enabled: true } });
    expect(enter.params).toEqual({ id: "ready", enabled: true });
    await respond(enter, { fullscreenId: "ready" });
    const cliResult = await entering;
    expect(cliResult).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(cliResult.stdout)).toEqual({ fullscreenId: "ready" });

    const exiting = mcp.callTool({ name: "embed_browser", arguments: { id: "ready", operation: "fullscreen", input: { enabled: false } } });
    const exit = await host.request();
    expect(exit).toMatchObject({ method: "fullscreen", params: { id: "ready", enabled: false } });
    await respond(exit, { fullscreenId: null });
    const reply = await exiting;
    expect(reply.isError).not.toBe(true);
    expect(reply.structuredContent).toEqual({ fullscreenId: null });
    expect(await state()).toEqual(active);
    expect(active.ui).toEqual({ activeEmbedId: "ready", selectedIds: ["ready"] });
    expect(active).toMatchObject({ dirty: false, canUndo: false });
  });

  test("CLI and MCP authorize source terminal status pages while pending input is denied before dispatch", async () => {
    for (const id of ["error-page", "missing-page"]) {
      await engine.call("set_active_embed", { id });
      const before = await state();
      const inspecting = cli({ id, operation: "inspect" });
      const inspection = await host.request();
      expect(inspection).toMatchObject({ method: "inspect", params: { id } });
      const inspected = { activeId: id, title: "Excalidraw Embedded Content" };
      await respond(inspection, inspected);
      const cliResult = await inspecting;
      expect(cliResult).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(cliResult.stdout)).toEqual(inspected);

      const typing = mcp.callTool({ name: "embed_browser", arguments: { id, operation: "key", input: { phase: "down", key: "Tab" } } });
      const key = await host.request();
      expect(key).toMatchObject({ method: "key", params: { id, key: "Tab" } });
      await respond(key, { handled: true });
      const reply = await typing;
      expect(reply.isError).not.toBe(true);
      expect(reply.structuredContent).toEqual({ handled: true });
      expect(await state()).toEqual(before);
    }

    const before = await state();
    const deniedCli = await cli({ id: "pending", operation: "key", input: { phase: "down", key: "Tab" } });
    expect(deniedCli.code).toBe(1);
    expect(deniedCli.stderr).toContain("EMBED_UNAVAILABLE");
    const deniedMcp = await mcp.callTool({ name: "embed_browser", arguments: { id: "pending", operation: "pointer", input: { phase: "down", x: 20, y: 20 } } });
    expect(deniedMcp.isError).toBe(true);
    expect(JSON.stringify(deniedMcp.content)).toContain("EMBED_UNAVAILABLE");
    expect(await state()).toEqual(before);
    await engine.call("set_active_embed", { id: "ready" });
    const authorized = engine.call("embed_browser", { id: "ready", operation: "inspect" });
    const next = await host.request();
    expect(next).toMatchObject({ method: "inspect", params: { id: "ready" } });
    await respond(next, { inspected: true });
    await expect(authorized).resolves.toEqual({ inspected: true });
  });

  test("CLI and MCP read inactive pending previews without activating them or changing selection and history", async () => {
    await engine.call("set_active_embed", { id: null });
    await engine.call("select", { ids: ["shape"] });
    const before = await state();
    expect(before.ui).toEqual({ activeEmbedId: null, selectedIds: ["shape"] });
    expect(before).toMatchObject({ dirty: false, canUndo: false });
    const elements = z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() })) }).parse(before.document).elements;
    expect(elements.find(element => element.id === "deleted")).toEqual({ id: "deleted", isDeleted: true });

    const inspecting = cli({ id: "pending", operation: "inspect" });
    const inspection = await host.request();
    expect(inspection).toMatchObject({ method: "inspect", params: { id: "pending" } });
    const inspected = { activeId: null, title: "Pending local preview", text: "Partial HTML" };
    await respond(inspection, inspected);
    const cliResult = await inspecting;
    expect(cliResult).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(cliResult.stdout)).toEqual(inspected);

    const capturing = mcp.callTool({ name: "embed_browser", arguments: { id: "pending", operation: "screenshot" } });
    const capture = await host.request();
    expect(capture).toMatchObject({ method: "screenshot", params: { id: "pending" } });
    await respond(capture, screenshot);
    const reply = await capturing;
    expect(reply.isError).not.toBe(true);
    expect(reply.content).toContainEqual({ type: "image", mimeType: "image/png", data: image });
    expect(await state()).toEqual(before);

    for (const operation of ["inspect", "screenshot"] as const) for (const id of ["locked", "deleted", "unapproved", "shape", "missing"]) {
      await expect(engine.call("embed_browser", { id, operation })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
    }
    await expect(engine.call("embed_browser", { id: "ready", operation: "key", input: { phase: "down", key: "Tab" } }))
      .rejects.toMatchObject({ code: "EMBED_NOT_ACTIVE" });
    expect(await state()).toEqual(before);

    await engine.call("set_active_embed", { id: "ready" });
    const active = await state();
    const other = engine.call("embed_browser", { id: "other", operation: "inspect" });
    const request = await host.request();
    expect(request).toMatchObject({ method: "inspect", params: { id: "other" } });
    await respond(request, { inspected: true });
    await expect(other).resolves.toEqual({ inspected: true });
    expect(await state()).toEqual(active);
  });

  test("CLI and MCP can restart a displayable pending page without granting input or changing the drawing", async () => {
    await engine.call("set_active_embed", { id: null });
    const before = await state();
    const tools = await mcp.listTools();
    const browserTool = tools.tools.find(tool => tool.name === "embed_browser");
    expect(JSON.stringify(browserTool?.inputSchema.properties?.operation)).toContain('"restart"');

    const deniedCli = await cli({ id: "ready", operation: "key", input: { phase: "down", key: "Tab" } });
    expect(deniedCli.code).toBe(1);
    expect(deniedCli.stderr).toContain("EMBED_NOT_ACTIVE");
    const deniedMcp = await mcp.callTool({ name: "embed_browser", arguments: {
      id: "pending", operation: "key", input: { phase: "down", key: "a" },
    } });
    expect(deniedMcp.isError).toBe(true);
    expect(JSON.stringify(deniedMcp.content)).toContain("EMBED_UNAVAILABLE");
    await expect(engine.call("set_active_embed", { id: "pending" })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
    for (const id of ["locked", "unapproved", "shape", "missing"]) {
      await expect(engine.call("embed_browser", { id, operation: "restart" }))
        .rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
    }
    const invalid = await cli({ id: "ready", operation: "restart", input: { phase: "down", key: "x" } });
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain("INVALID_PARAMS");

    const restartingCli = cli({ id: "pending", operation: "restart", input: {} });
    const cliRequest = await host.request();
    expect(cliRequest).toMatchObject({ method: "restart", params: { id: "pending" } });
    expect(cliRequest.params).toEqual({ id: "pending" });
    expect(await bounded(state())).toEqual(before);
    await respond(cliRequest, { restarted: true });
    const cliResult = await restartingCli;
    expect(cliResult).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(cliResult.stdout)).toEqual({ restarted: true });

    const restartingMcp = mcp.callTool({ name: "embed_browser", arguments: { id: "pending", operation: "restart" } });
    const mcpRequest = await host.request();
    expect(mcpRequest).toMatchObject({ method: "restart", params: { id: "pending" } });
    expect(mcpRequest.requestId).not.toBe(cliRequest.requestId);
    await respond(mcpRequest, { restarted: true });
    const mcpResult = await restartingMcp;
    expect(mcpResult.isError).not.toBe(true);
    expect(mcpResult.structuredContent).toEqual({ restarted: true });
    expect(await state()).toEqual(before);
  });

  test("authorization and revisions are checked while pending browser IO leaves document commands and completion unblocked", async () => {
    await engine.call("set_active_embed", { id: "ready" });
    const before = await state();
    for (const [id, code] of [["other", "EMBED_NOT_ACTIVE"], ["pending", "EMBED_UNAVAILABLE"], ["shape", "EMBED_UNAVAILABLE"], ["missing", "EMBED_UNAVAILABLE"]] as const) {
      await expect(engine.call("embed_browser", { id, operation: "key", input: { phase: "down", key: "Tab" } })).rejects.toMatchObject({ code });
    }
    await expect(engine.call("embed_browser", { id: "ready", operation: "inspect", expectedRevision: before.revision - 1 }))
      .rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await expect(engine.call("embed_browser", { id: "ready", operation: "pointer", input: { phase: "down", y: 1 } }))
      .rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(await state()).toEqual(before);

    const pending = engine.call("embed_browser", { id: "ready", operation: "inspect", expectedRevision: before.revision });
    const request = await host.request();
    expect(await bounded(state())).toEqual(before);
    await bounded(engine.call("create_elements", { elements: [{ id: "while-browser-pending", type: "ellipse", x: 500, y: 20, width: 80, height: 60 }] }));
    const edited = await state(); expect(edited.dirty).toBe(true); expect(edited.canUndo).toBe(true);
    await bounded(respond(request, { inspected: true }));
    await expect(pending).resolves.toEqual({ inspected: true });
    expect(await state()).toEqual(edited);
    await engine.call("undo");
    expect(await state()).toMatchObject({ dirty: false, canUndo: false, canRedo: true });
  });

  test("host disconnect rejects pending work and reattachment cannot replay it or accept an old token", async () => {
    await engine.call("set_active_embed", { id: null });
    const pending = engine.call("embed_browser", { id: "ready", operation: "restart" }).catch(error => error);
    const old = await host.request();
    expect(old.method).toBe("restart");
    host.socket.destroy();
    expect(await bounded(pending)).toMatchObject({ code: "BROWSER_DISCONNECTED", message: expect.stringContaining("outcome is unknown") });
    await expect(engine.call("embed_browser", { id: "ready", operation: "restart" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    await engine.call("set_active_embed", { id: "ready" });
    const fresh = engine.call("embed_browser", { id: "ready", operation: "screenshot" });
    const request = await host.request();
    expect(request.method).toBe("screenshot"); expect(request.requestId).not.toBe(old.requestId); expect(request.hostToken).not.toBe(old.hostToken);
    await expect(completion.call("ui.browser_result", { requestId: request.requestId, hostToken: old.hostToken, result: "forged" }))
      .rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(request, screenshot);
    await expect(fresh).resolves.toEqual(screenshot);
    expect(await state()).toMatchObject({ dirty: false, canUndo: false, canRedo: true });
  });

  test("a new native window transfers browser ownership without replaying the previous window's input", async () => {
    const pending = engine.call("embed_browser", { id: "ready", operation: "inspect" }).catch(error => error);
    const previous = host, old = await previous.request();
    host = await reverseHost(socket); hostSockets.push(host.socket);
    expect(await bounded(pending)).toMatchObject({ code: "BROWSER_DISCONNECTED" });
    previous.socket.destroy();
    const fresh = engine.call("embed_browser", { id: "ready", operation: "inspect" });
    const request = await host.request();
    expect(request.requestId).not.toBe(old.requestId);
    expect(request.hostToken).not.toBe(old.hostToken);
    await expect(respond(old, { stale: true })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(request, { currentWindow: true });
    await expect(fresh).resolves.toEqual({ currentWindow: true });
    expect(await state()).toMatchObject({ dirty: false, canUndo: false, canRedo: true });
  });

  test("CLI and MCP can answer dialogs while browser input awaits its acknowledgement", async () => {
    await engine.call("set_active_embed", { id: "ready" });
    const before = await state();
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_dialog");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties?.accept).toMatchObject({ type: "boolean" });
    expect(tool?.description).toContain("before_unload accept:true means Leave");
    for (const params of [
      { action: "list", dialogId: randomUUID() }, { action: "list", text: "unexpected" },
      { action: "respond", dialogId: randomUUID() }, { action: "respond", accept: true },
      { action: "respond", dialogId: randomUUID(), accept: true, id: "ready" }, { action: "evaluate" },
    ]) await expect(engine.call("browser_dialog", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    const invalid = await mcp.callTool({ name: "browser_dialog", arguments: { action: "respond", dialogId: "not-a-uuid", accept: true } });
    expect(invalid.isError).toBe(true); expect(JSON.stringify(invalid.content)).toContain("INVALID_PARAMS");
    await expect(engine.call("browser_dialog", { action: "list", expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(await state()).toEqual(before);

    const typing = engine.call("embed_browser", { id: "ready", operation: "key", input: { phase: "down", key: "Enter" } });
    const key = await host.request();
    expect(key.method).toBe("key");
    const record = { id: randomUUID(), type: "prompt", message: "Choose a label", defaultText: "Original" };
    const listing = mcp.callTool({ name: "browser_dialog", arguments: { action: "list", expectedRevision: before.revision } });
    const list = await host.request();
    expect(list).toMatchObject({ method: "dialog_list", params: {} });
    expect(list.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    await respond(list, { dialogs: [record] });
    const listed = await bounded(listing);
    expect(listed.isError).not.toBe(true); expect(listed.structuredContent).toEqual({ dialogs: [record] });

    const answering = cli({ action: "respond", dialogId: record.id, accept: true, text: "日本😀" }, "browser_dialog");
    const answer = await host.request();
    expect(answer).toMatchObject({ method: "dialog_respond", params: { dialogId: record.id, accept: true, text: "日本😀" } });
    expect(answer.params).not.toHaveProperty("id");
    await respond(answer, { responded: true, dialogId: record.id });
    const answered = await bounded(answering);
    expect(answered).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(answered.stdout)).toEqual({ responded: true, dialogId: record.id });
    await respond(key, { handled: true });
    await expect(typing).resolves.toEqual({ handled: true });

    const stale = mcp.callTool({ name: "browser_dialog", arguments: { action: "respond", dialogId: record.id, accept: false } });
    const expired = await host.request();
    await completion.call("ui.browser_result", { requestId: expired.requestId, hostToken: expired.hostToken,
      error: { code: "NOT_FOUND", message: "This dialog has already been answered" } });
    const rejected = await stale;
    expect(rejected.isError).toBe(true); expect(JSON.stringify(rejected.content)).toContain("NOT_FOUND");
    expect(await state()).toEqual(before);
  }, 15_000);

  test("CLI and MCP control downloads after iframe deletion without changing drawing state or history", async () => {
    const scene = z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() })) }).parse(await engine.call("get_scene"));
    await engine.call("delete_elements", { ids: scene.elements.filter(element => !element.isDeleted).map(element => element.id) });
    await engine.call("save");
    const before = await state();
    expect(z.object({ elements: z.array(z.object({ isDeleted: z.boolean() })) }).parse(before.document).elements.every(element => element.isDeleted)).toBe(true);
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_download");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.properties).toHaveProperty("action");
    expect(JSON.stringify(tool?.inputSchema.properties?.action)).toContain('"save"');
    expect(tool?.description).toContain("outlive their iframe");

    for (const params of [
      { action: "list", downloadId: "unexpected" }, { action: "list", path: "/tmp/unrequested" },
      { action: "save", downloadId: "missing-path" }, { action: "save", path: "/tmp/missing-id" },
      { action: "cancel" }, { action: "cancel", downloadId: "one", path: "/tmp/unrequested" },
      { action: "save", downloadId: "one", path: "/tmp/null\0path" }, { action: "evaluate" },
      { action: "list", id: "deleted-iframe" },
    ]) await expect(engine.call("browser_download", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(commandSchemas.browser_download.safeParse({ action: "save", downloadId: "one", path: "relative.svg" }).success).toBe(false);
    const invalid = await mcp.callTool({ name: "browser_download", arguments: { action: "cancel", downloadId: "one", path: "/tmp/unrequested" } });
    expect(invalid.isError).toBe(true); expect(JSON.stringify(invalid.content)).toContain("INVALID_PARAMS");
    await expect(engine.call("browser_download", { action: "list", expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(await state()).toEqual(before);

    const record = { id: `${randomUUID()}:1`, uri: "blob:https://local.fixture/owned", suggestedName: "logo.svg", status: "requested",
      destination: null, receivedBytes: 0, totalBytes: null, error: null };
    const listing = cli({ action: "list", expectedRevision: before.revision }, "browser_download");
    const list = await host.request();
    expect(list).toMatchObject({ method: "download_list", params: {} });
    expect(list.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    await respond(list, { downloads: [record] });
    const listed = await listing;
    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(listed.stdout)).toEqual({ downloads: [record] });

    const saving = mcp.callTool({ name: "browser_download", arguments: { action: "save", downloadId: record.id, path: "exports/logo.svg" } });
    const save = await host.request(), path = join(directory, "exports/logo.svg");
    expect(save).toMatchObject({ method: "download_save", params: { downloadId: record.id, path } });
    expect(save.params).not.toHaveProperty("id");
    const saved = { ...record, status: "in_progress", destination: path };
    await respond(save, { download: saved });
    const savedReply = await saving;
    expect(savedReply.isError).not.toBe(true); expect(savedReply.structuredContent).toEqual({ download: saved });

    const cancelled = cli({ action: "cancel", downloadId: record.id }, "browser_download");
    const cancel = await host.request();
    expect(cancel).toMatchObject({ method: "download_cancel", params: { downloadId: record.id } });
    await respond(cancel, { download: { ...saved, status: "cancelled" } });
    const cancelledReply = await cancelled;
    expect(cancelledReply).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(cancelledReply.stdout)).toEqual({ download: { ...saved, status: "cancelled" } });
    expect(await state()).toEqual(before);
  }, 15_000);

  test("CLI and MCP submit literal caller-relative file choices while browser input is pending and after iframe deletion", async () => {
    const scene = z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() })) }).parse(await engine.call("get_scene"));
    const liveIds = scene.elements.filter(element => !element.isDeleted).map(element => element.id);
    if (liveIds.length) { await engine.call("delete_elements", { ids: liveIds }); await engine.call("save"); }
    const before = await state();
    expect(z.object({ elements: z.array(z.object({ isDeleted: z.boolean() })) }).parse(before.document).elements.every(element => element.isDeleted)).toBe(true);
    const chooserId = randomUUID(), childId = randomUUID();
    const record = { id: chooserId, popupId: childId, multiple: true, mimeTypes: ["text/plain"] };
    const lastNotice = { popupId: randomUUID(), code: "FILE_CHOOSER_FAILED", message: "An earlier closed page request failed" };
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_file_chooser");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties).toHaveProperty("paths");
    expect(tool?.description).toContain("not page acceptance or upload");
    for (const params of [
      { action: "list", chooserId }, { action: "list", paths: [] },
      { action: "select", chooserId }, { action: "select", paths: ["/tmp/owned"] },
      { action: "cancel", chooserId, paths: ["/tmp/owned"] }, { action: "cancel", chooserId: "invalid" },
      { action: "list", popupId: childId },
    ]) await expect(engine.call("browser_file_chooser", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(commandSchemas.browser_file_chooser.safeParse({ action: "select", chooserId, paths: ["relative.txt"] }).success).toBe(false);
    const emptyCli = await cli({ action: "select", chooserId, paths: [""] }, "browser_file_chooser");
    expect(emptyCli.code).toBe(1); expect(emptyCli.stderr).toContain("INVALID_PARAMS");
    const invalid = await mcp.callTool({ name: "browser_file_chooser", arguments: { action: "select", chooserId, paths: ["/tmp/null\0path"] } });
    expect(invalid.isError).toBe(true); expect(JSON.stringify(invalid.content)).toContain("INVALID_PARAMS");
    await expect(engine.call("browser_file_chooser", { action: "list", expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });

    const typing = engine.call("embed_browser", { popupId: childId, operation: "key", input: { phase: "down", key: "Enter" } });
    const key = await host.request(); expect(key.method).toBe("key");
    const listing = cli({ action: "list", expectedRevision: before.revision }, "browser_file_chooser");
    const list = await host.request();
    expect(list).toMatchObject({ method: "file_chooser_list", params: {} });
    expect(list.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    const catalog = { choosers: [record], lastNotice };
    await respond(list, catalog);
    const listed = await bounded(listing);
    expect(listed).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(listed.stdout)).toEqual(catalog);

    const relative = "picked files/日本😀 literal%20#?.txt";
    const selecting = mcp.callTool({ name: "browser_file_chooser", arguments: { action: "select", chooserId, paths: [relative, "second file.txt"] } });
    const select = await host.request();
    expect(select).toMatchObject({ method: "file_chooser_select", params: { chooserId, paths: [join(directory, relative), join(directory, "second file.txt")] } });
    expect(select.params).not.toHaveProperty("popupId");
    await respond(select, { submitted: true, chooserId });
    const selected = await bounded(selecting);
    expect(selected.isError).not.toBe(true); expect(selected.structuredContent).toEqual({ submitted: true, chooserId });
    await respond(key, { handled: true }); await typing;

    const stale = cli({ action: "cancel", chooserId }, "browser_file_chooser");
    const expired = await host.request();
    expect(expired).toMatchObject({ method: "file_chooser_cancel", params: { chooserId } });
    await completion.call("ui.browser_result", { requestId: expired.requestId, hostToken: expired.hostToken,
      error: { code: "NOT_FOUND", message: "The native UI has already answered this file request" } });
    const rejected = await stale;
    expect(rejected.code).toBe(1); expect(rejected.stderr).toContain("NOT_FOUND");

    const nextId = randomUUID();
    const rejectedChoice = mcp.callTool({ name: "browser_file_chooser", arguments: { action: "select", chooserId: nextId, paths: ["missing file.txt"] } });
    const badPath = await host.request();
    expect(badPath.params).toEqual({ chooserId: nextId, paths: [join(directory, "missing file.txt")] });
    await completion.call("ui.browser_result", { requestId: badPath.requestId, hostToken: badPath.hostToken,
      error: { code: "FILE_NOT_SELECTABLE", message: "Choose existing regular files" } });
    const badChoice = await rejectedChoice;
    expect(badChoice.isError).toBe(true); expect(JSON.stringify(badChoice.content)).toContain("FILE_NOT_SELECTABLE");
    const cancelling = mcp.callTool({ name: "browser_file_chooser", arguments: { action: "cancel", chooserId: nextId } });
    const cancel = await host.request();
    expect(cancel).toMatchObject({ method: "file_chooser_cancel", params: { chooserId: nextId } });
    await respond(cancel, { cancelled: true, chooserId: nextId });
    expect((await cancelling).structuredContent).toEqual({ cancelled: true, chooserId: nextId });

    const cliChoice = cli({ action: "select", chooserId: randomUUID(), paths: [relative] }, "browser_file_chooser");
    const fromCli = await host.request();
    expect(fromCli.params.paths).toEqual([join(directory, relative)]);
    const submitted = { submitted: true, chooserId: fromCli.params.chooserId };
    await respond(fromCli, submitted);
    const cliSelected = await cliChoice;
    expect(cliSelected).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(cliSelected.stdout)).toEqual(submitted);
    expect(await state()).toEqual(before);
  }, 15_000);

  test("a lost file selection acknowledgement is unknown and is never replayed to a replacement host", async () => {
    const before = await state(), chooserId = randomUUID();
    const selecting = mcp.callTool({ name: "browser_file_chooser", arguments: { action: "select", chooserId, paths: ["owned fixture.txt"] } });
    const old = await host.request();
    expect(old.method).toBe("file_chooser_select");
    host.socket.destroy();
    const failed = await bounded(selecting);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("BROWSER_DISCONNECTED");
    expect(JSON.stringify(failed.content)).toContain("outcome is unknown");
    await expect(engine.call("browser_file_chooser", { action: "list" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const listing = engine.call("browser_file_chooser", { action: "list" });
    const fresh = await host.request();
    expect(fresh).toMatchObject({ method: "file_chooser_list", params: {} });
    expect(fresh.requestId).not.toBe(old.requestId);
    await expect(respond(old, { submitted: true, chooserId })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(fresh, { choosers: [], lastNotice: null });
    await expect(listing).resolves.toEqual({ choosers: [], lastNotice: null });
    expect(await state()).toEqual(before);
  });

  test("CLI and MCP share exact web option menus after iframe deletion while pending input leaves the document queue free", async () => {
    const scene = z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() })) }).parse(await engine.call("get_scene"));
    const liveIds = scene.elements.filter(element => !element.isDeleted).map(element => element.id);
    if (liveIds.length) { await engine.call("delete_elements", { ids: liveIds }); await engine.call("save"); }
    const before = await state(), menuId = randomUUID(), popupId = randomUUID();
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_option_menu");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties).toHaveProperty("index");
    expect(tool?.description).toContain("not the page's final value");
    for (const params of [{ action: "list", index: 0 }, { action: "select", menuId }, { action: "cancel", menuId, index: 0 }]) {
      await assert.rejects(engine.call("browser_option_menu", params), { code: "INVALID_PARAMS" });
    }
    await assert.rejects(engine.call("browser_option_menu", { action: "list", expectedRevision: before.revision - 1 }), { code: "REVISION_CONFLICT" });
    const invalidCli = await cli({ action: "select", menuId, index: -1 }, "browser_option_menu");
    expect(invalidCli.code).toBe(1); expect(invalidCli.stderr).toContain("INVALID_PARAMS");
    const invalidMcp = await mcp.callTool({ name: "browser_option_menu", arguments: { action: "select", menuId: "invalid", index: 0 } });
    expect(invalidMcp.isError).toBe(true); expect(JSON.stringify(invalidMcp.content)).toContain("INVALID_PARAMS");

    const typing = engine.call("embed_browser", { popupId, operation: "key", input: { phase: "down", key: "ArrowDown" } });
    const key = await host.request(); expect(key.method).toBe("key");
    const catalog = { menus: [{ id: menuId, popupId, items: [
      { index: 0, label: "Group Ω", tooltip: null, enabled: true, selected: false, groupLabel: true, groupChild: false },
      { index: 1, label: "Unavailable", tooltip: "Disabled choice", enabled: false, selected: true, groupLabel: false, groupChild: true },
      { index: 2, label: "日本𝄞", tooltip: "", enabled: true, selected: false, groupLabel: false, groupChild: true },
      { index: 3, label: "", tooltip: null, enabled: true, selected: false, groupLabel: false, groupChild: false },
    ] }], lastNotice: { popupId: randomUUID(), code: "OPTION_MENU_FAILED", message: "A previously closed page's notice" } };
    const listing = cli({ action: "list", expectedRevision: before.revision }, "browser_option_menu");
    const list = await host.request();
    expect(list).toMatchObject({ method: "option_menu_list", params: {} });
    expect(list.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    await respond(list, catalog);
    const listed = await bounded(listing);
    expect(listed).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(listed.stdout)).toEqual(catalog);
    const mcpListing = mcp.callTool({ name: "browser_option_menu", arguments: { action: "list" } });
    const mcpList = await host.request();
    await respond(mcpList, catalog);
    expect((await mcpListing).structuredContent).toEqual(catalog);

    const disabled = mcp.callTool({ name: "browser_option_menu", arguments: { action: "select", menuId, index: 1 } });
    const invalidItem = await host.request();
    expect(invalidItem).toMatchObject({ method: "option_menu_select", params: { menuId, index: 1 } });
    await completion.call("ui.browser_result", { requestId: invalidItem.requestId, hostToken: invalidItem.hostToken,
      error: { code: "INVALID_PARAMS", message: "This item is disabled" } });
    const rejectedItem = await disabled;
    expect(rejectedItem.isError).toBe(true); expect(JSON.stringify(rejectedItem.content)).toContain("INVALID_PARAMS");
    const selecting = mcp.callTool({ name: "browser_option_menu", arguments: { action: "select", menuId, index: 2 } });
    const select = await host.request();
    expect(select).toMatchObject({ method: "option_menu_select", params: { menuId, index: 2 } });
    expect(select.params).toEqual({ menuId, index: 2 });
    await respond(select, { submitted: true, menuId, index: 2 });
    const selected = await bounded(selecting);
    expect(selected.isError).not.toBe(true); expect(selected.structuredContent).toEqual({ submitted: true, menuId, index: 2 });
    await respond(key, { handled: true }); await typing;

    const stale = cli({ action: "cancel", menuId }, "browser_option_menu");
    const expired = await host.request();
    await completion.call("ui.browser_result", { requestId: expired.requestId, hostToken: expired.hostToken,
      error: { code: "NOT_FOUND", message: "The native UI has already answered this menu" } });
    const rejected = await stale;
    expect(rejected.code).toBe(1); expect(rejected.stderr).toContain("NOT_FOUND");
    const nextId = randomUUID(), cancelling = cli({ action: "cancel", menuId: nextId }, "browser_option_menu");
    const cancel = await host.request();
    expect(cancel).toMatchObject({ method: "option_menu_cancel", params: { menuId: nextId } });
    await respond(cancel, { cancelled: true, menuId: nextId });
    const cancelled = await cancelling;
    expect(cancelled).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(cancelled.stdout)).toEqual({ cancelled: true, menuId: nextId });
    expect(await state()).toEqual(before);
  }, 15_000);

  test("a lost option selection response stays unknown and is never replayed to a replacement browser host", async () => {
    const before = await state(), menuId = randomUUID();
    const selecting = mcp.callTool({ name: "browser_option_menu", arguments: { action: "select", menuId, index: 0 } });
    const old = await host.request();
    expect(old).toMatchObject({ method: "option_menu_select", params: { menuId, index: 0 } });
    host.socket.destroy();
    const failed = await bounded(selecting);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("BROWSER_DISCONNECTED");
    expect(JSON.stringify(failed.content)).toContain("outcome is unknown");
    await assert.rejects(engine.call("browser_option_menu", { action: "list" }), { code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const listing = engine.call("browser_option_menu", { action: "list" });
    const fresh = await host.request();
    expect(fresh).toMatchObject({ method: "option_menu_list", params: {} });
    expect(fresh.requestId).not.toBe(old.requestId);
    await assert.rejects(respond(old, { submitted: true, menuId, index: 0 }), { code: "BROWSER_HOST_MISMATCH" });
    await respond(fresh, { menus: [], lastNotice: null });
    expect(await listing).toEqual({ menus: [], lastNotice: null });
    expect(await state()).toEqual(before);
  });

  test("CLI and MCP share native color precision, previews and terminal decisions after iframe deletion without drawing changes", async () => {
    const scene = z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() })) }).parse(await engine.call("get_scene"));
    const liveIds = scene.elements.filter(element => !element.isDeleted).map(element => element.id);
    if (liveIds.length) { await engine.call("delete_elements", { ids: liveIds }); await engine.call("save"); }
    const before = await state(), chooserId = randomUUID(), childChooserId = randomUUID(), popupId = randomUUID();
    const rgba = [0.12345678901234566, 1, 0, 0.3333333333333333];
    const nativeRgba = [0.12345679104328156, 1, 0, 0.3333333432674408];
    const record = { id: chooserId, popupId: null, rgba: [0.07058823529411765, 0.13333333333333333, 0.2, 1] };
    const childRecord = { id: childChooserId, popupId, rgba: [1, 0, 0.5, 0.75] };
    const catalog = { choosers: [record, childRecord], lastNotice: { popupId: randomUUID(), code: "COLOR_CHOOSER_FAILED", message: "Earlier inactive page notice" } };
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_color_chooser");
    expect(tool?.inputSchema.type).toBe("object"); expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties).toHaveProperty("rgba"); expect(tool?.description).toContain("does not promise the request remains pending");
    for (const params of [{ action: "list", rgba }, { action: "set", chooserId }, { action: "finish", chooserId, rgba: [1, 0, 0] }, { action: "cancel", chooserId, rgba }]) {
      await assert.rejects(engine.call("browser_color_chooser", params), { code: "INVALID_PARAMS" });
    }
    await assert.rejects(engine.call("browser_color_chooser", { action: "set", chooserId, rgba, expectedRevision: before.revision - 1 }), { code: "REVISION_CONFLICT" });
    const invalidCli = await cli({ action: "set", chooserId, rgba: [1, 0, 0, 1.1] }, "browser_color_chooser");
    expect(invalidCli.code).toBe(1); expect(invalidCli.stderr).toContain("INVALID_PARAMS");
    const invalidMcp = await mcp.callTool({ name: "browser_color_chooser", arguments: { action: "finish", chooserId: "invalid" } });
    expect(invalidMcp.isError).toBe(true); expect(JSON.stringify(invalidMcp.content)).toContain("INVALID_PARAMS");

    const typing = engine.call("embed_browser", { popupId, operation: "key", input: { phase: "down", key: "Enter" } });
    const key = await host.request(); expect(key.method).toBe("key");
    const listing = cli({ action: "list", expectedRevision: before.revision }, "browser_color_chooser");
    const list = await host.request(); expect(list).toMatchObject({ method: "color_chooser_list", params: {} });
    expect(list.params).toEqual({}); expect(await bounded(state())).toEqual(before);
    await respond(list, catalog);
    const listed = await bounded(listing);
    expect(listed).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(listed.stdout)).toEqual(catalog);
    const previewing = mcp.callTool({ name: "browser_color_chooser", arguments: { action: "set", chooserId, rgba } });
    const preview = await host.request();
    expect(preview).toMatchObject({ method: "color_chooser_set", params: { chooserId, rgba } }); expect(preview.params).toEqual({ chooserId, rgba });
    const snapshot = { chooser: { ...record, rgba: nativeRgba } };
    await respond(preview, snapshot);
    const previewed = await bounded(previewing);
    expect(previewed.isError).not.toBe(true); expect(previewed.structuredContent).toEqual(snapshot);
    const finishing = cli({ action: "finish", chooserId }, "browser_color_chooser");
    const finish = await host.request();
    expect(finish).toMatchObject({ method: "color_chooser_finish", params: { chooserId } }); expect(finish.params).not.toHaveProperty("rgba");
    await respond(finish, { finished: true, chooserId });
    const finished = await bounded(finishing);
    expect(finished).toMatchObject({ code: 0, stderr: "" }); expect(JSON.parse(finished.stdout)).toEqual({ finished: true, chooserId });
    await respond(key, { handled: true }); await typing;

    const cancelling = mcp.callTool({ name: "browser_color_chooser", arguments: { action: "cancel", chooserId: childChooserId } });
    const cancel = await host.request(); expect(cancel).toMatchObject({ method: "color_chooser_cancel", params: { chooserId: childChooserId } });
    await respond(cancel, { cancelled: true, chooserId: childChooserId });
    expect((await cancelling).structuredContent).toEqual({ cancelled: true, chooserId: childChooserId });
    const stale = mcp.callTool({ name: "browser_color_chooser", arguments: { action: "set", chooserId: childChooserId, rgba } });
    const expired = await host.request();
    await completion.call("ui.browser_result", { requestId: expired.requestId, hostToken: expired.hostToken,
      error: { code: "NOT_FOUND", message: "The native UI has already finished this color request" } });
    const rejected = await stale;
    expect(rejected.isError).toBe(true); expect(JSON.stringify(rejected.content)).toContain("NOT_FOUND");

    const finalId = randomUUID(), finalizing = mcp.callTool({ name: "browser_color_chooser", arguments: { action: "finish", chooserId: finalId, rgba } });
    const final = await host.request();
    expect(final).toMatchObject({ method: "color_chooser_finish", params: { chooserId: finalId, rgba } });
    await respond(final, { finished: true, chooserId: finalId });
    expect((await finalizing).structuredContent).toEqual({ finished: true, chooserId: finalId });
    expect(await state()).toEqual(before);
  }, 15_000);

  test("a lost live color preview remains unknown and is never replayed to a replacement browser host", async () => {
    const before = await state(), chooserId = randomUUID();
    const previewing = mcp.callTool({ name: "browser_color_chooser", arguments: { action: "set", chooserId, rgba: [0, 1, 0, 0.5] } });
    const old = await host.request(); expect(old.method).toBe("color_chooser_set");
    host.socket.destroy();
    const failed = await bounded(previewing);
    expect(failed.isError).toBe(true); expect(JSON.stringify(failed.content)).toContain("BROWSER_DISCONNECTED");
    expect(JSON.stringify(failed.content)).toContain("outcome is unknown");
    await assert.rejects(engine.call("browser_color_chooser", { action: "list" }), { code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const listing = engine.call("browser_color_chooser", { action: "list" });
    const fresh = await host.request(); expect(fresh).toMatchObject({ method: "color_chooser_list", params: {} });
    expect(fresh.requestId).not.toBe(old.requestId);
    await assert.rejects(respond(old, { chooser: { id: chooserId, popupId: null, rgba: [0, 1, 0, 0.5] } }), { code: "BROWSER_HOST_MISMATCH" });
    await respond(fresh, { choosers: [], lastNotice: null }); expect(await listing).toEqual({ choosers: [], lastNotice: null });
    expect(await state()).toEqual(before);
  });

  test("download failures and host loss keep unknown outcomes explicit and never replay decisions", async () => {
    const before = await state();
    const saving = mcp.callTool({ name: "browser_download", arguments: { action: "save", downloadId: "already-decided", path: "exists.svg" } });
    const save = await host.request();
    await completion.call("ui.browser_result", { requestId: save.requestId, hostToken: save.hostToken,
      error: { code: "DOWNLOAD_DECIDED", message: "This download already has a destination" } });
    const rejected = await saving;
    expect(rejected.isError).toBe(true); expect(JSON.stringify(rejected.content)).toContain("DOWNLOAD_DECIDED");
    const cancelled = engine.call("browser_download", { action: "cancel", downloadId: "pending-owned" }).catch(error => error);
    const old = await host.request();
    expect(old.method).toBe("download_cancel");
    host.socket.destroy();
    expect(await bounded(cancelled)).toMatchObject({ code: "BROWSER_DISCONNECTED", message: expect.stringContaining("outcome is unknown") });
    await expect(engine.call("browser_download", { action: "list" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const listing = engine.call("browser_download", { action: "list" });
    const request = await host.request();
    expect(request).toMatchObject({ method: "download_list", params: {} });
    expect(request.requestId).not.toBe(old.requestId);
    await expect(respond(old, { download: { id: "pending-owned", status: "cancelled" } })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(request, { downloads: [] });
    await expect(listing).resolves.toEqual({ downloads: [] });
    expect(await state()).toEqual(before);
  });

  test("CLI and MCP query and explicitly mute browser audio after iframe deletion without drawing changes", async () => {
    const before = await state();
    expect(z.object({ elements: z.array(z.object({ isDeleted: z.boolean() })) }).parse(before.document).elements.every(element => element.isDeleted)).toBe(true);
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_audio");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties?.muted).toMatchObject({ type: "boolean" });
    expect(tool?.description).toContain("muted by default");
    for (const params of [{ muted: "false" }, { muted: 0 }, { muted: null }, { muted: true, id: "deleted" }, { action: "unmute" }]) {
      await expect(engine.call("browser_audio", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    await expect(engine.call("browser_audio", { muted: false, expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    const invalid = await mcp.callTool({ name: "browser_audio", arguments: { muted: "true" } });
    expect(invalid.isError).toBe(true); expect(JSON.stringify(invalid.content)).toContain("INVALID_PARAMS");
    expect(await state()).toEqual(before);

    const querying = cli({ expectedRevision: before.revision }, "browser_audio");
    const query = await host.request();
    expect(query).toMatchObject({ method: "audio", params: {} });
    expect(query.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    await respond(query, { muted: true, playingAudio: false });
    const queried = await querying;
    expect(queried).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(queried.stdout)).toEqual({ muted: true, playingAudio: false });

    const unmuting = mcp.callTool({ name: "browser_audio", arguments: { muted: false } });
    const unmute = await host.request();
    expect(unmute).toMatchObject({ method: "audio", params: { muted: false } });
    expect(unmute.params).toEqual({ muted: false });
    await respond(unmute, { muted: false, playingAudio: false });
    const unmuted = await unmuting;
    expect(unmuted.isError).not.toBe(true); expect(unmuted.structuredContent).toEqual({ muted: false, playingAudio: false });

    const muting = cli({ muted: true }, "browser_audio");
    const mute = await host.request();
    expect(mute).toMatchObject({ method: "audio", params: { muted: true } });
    await respond(mute, { muted: true, playingAudio: true });
    const muted = await muting;
    expect(muted).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(muted.stdout)).toEqual({ muted: true, playingAudio: true });
    expect(await state()).toEqual(before);
  });

  test("lost audio acknowledgements remain unknown and unmuting is not replayed to a replacement host", async () => {
    const before = await state();
    const unmuting = mcp.callTool({ name: "browser_audio", arguments: { muted: false } });
    const old = await host.request();
    expect(old).toMatchObject({ method: "audio", params: { muted: false } });
    host.socket.destroy();
    const failed = await bounded(unmuting);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("BROWSER_DISCONNECTED");
    expect(JSON.stringify(failed.content)).toContain("outcome is unknown");
    await expect(engine.call("browser_audio")).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const querying = engine.call("browser_audio");
    const query = await host.request();
    expect(query).toMatchObject({ method: "audio", params: {} });
    expect(query.params).toEqual({});
    expect(query.requestId).not.toBe(old.requestId);
    await expect(respond(old, { muted: false, playingAudio: false })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(query, { muted: true, playingAudio: false });
    await expect(querying).resolves.toEqual({ muted: true, playingAudio: false });
    expect(await state()).toEqual(before);
  });

  test("dialogs outlive iframe deletion and a lost response is never replayed to a new browser host", async () => {
    const before = await state();
    expect(z.object({ elements: z.array(z.object({ isDeleted: z.boolean() })) }).parse(before.document).elements.every(element => element.isDeleted)).toBe(true);
    const record = { id: randomUUID(), type: "before_unload", message: "Leave this page?", defaultText: null };
    const listing = cli({ action: "list" }, "browser_dialog");
    const list = await host.request();
    expect(list).toMatchObject({ method: "dialog_list", params: {} });
    await respond(list, { dialogs: [record] });
    const listed = await listing;
    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(listed.stdout)).toEqual({ dialogs: [record] });

    const answering = mcp.callTool({ name: "browser_dialog", arguments: { action: "respond", dialogId: record.id, accept: false } });
    const old = await host.request();
    expect(old).toMatchObject({ method: "dialog_respond", params: { dialogId: record.id, accept: false } });
    host.socket.destroy();
    const failed = await bounded(answering);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("BROWSER_DISCONNECTED");
    expect(JSON.stringify(failed.content)).toContain("outcome is unknown");
    await expect(engine.call("browser_dialog", { action: "list" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const querying = engine.call("browser_dialog", { action: "list" });
    const query = await host.request();
    expect(query).toMatchObject({ method: "dialog_list", params: {} });
    expect(query.params).toEqual({});
    expect(query.requestId).not.toBe(old.requestId);
    await expect(respond(old, { responded: true, dialogId: record.id })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(query, { dialogs: [] });
    await expect(querying).resolves.toEqual({ dialogs: [] });
    expect(await state()).toEqual(before);
  });

  test("CLI and MCP discover, present, read and close explicit popups after their canvas iframe is deleted", async () => {
    const before = await state();
    expect(z.object({ elements: z.array(z.object({ isDeleted: z.boolean() })) }).parse(before.document).elements.every(element => element.isDeleted)).toBe(true);
    const popupId = randomUUID(), record = { id: popupId, sourcePopupId: null, title: "Related fixture",
      uri: "https://local.fixture/posted", ready: true, navigationSerial: 2 };
    const lastNotice = { popupId: randomUUID(), code: "POPUP_LOAD_FAILED", message: "A previously closed fixture page failed to load" };
    const tools = await mcp.listTools(), tool = tools.tools.find(tool => tool.name === "browser_popup");
    expect(tool?.inputSchema.type).toBe("object");
    expect(tool?.inputSchema.additionalProperties).toBe(false);
    expect(tool?.inputSchema.properties).toHaveProperty("popupId");
    expect(tool?.description).toContain("without closing it");
    expect(tool?.description).toContain("not current navigation status");
    const browser = tools.tools.find(tool => tool.name === "embed_browser");
    expect(browser?.inputSchema.type).toBe("object");
    expect(browser?.inputSchema.properties).toHaveProperty("popupId");
    for (const params of [{ action: "list", popupId }, { action: "select" }, { action: "close", popupId: null }, { action: "close", popupId, force: true }]) {
      await expect(engine.call("browser_popup", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    for (const params of [
      { operation: "inspect" }, { id: "ready", popupId, operation: "inspect" },
      { popupId, operation: "fullscreen", input: { enabled: true } }, { popupId, operation: "restart" },
    ]) await expect(engine.call("embed_browser", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    const invalid = await mcp.callTool({ name: "embed_browser", arguments: { popupId, operation: "restart" } });
    expect(invalid.isError).toBe(true); expect(JSON.stringify(invalid.content)).toContain("INVALID_PARAMS");
    await expect(engine.call("browser_popup", { action: "select", popupId, expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await expect(engine.call("embed_browser", { popupId, operation: "inspect", expectedRevision: before.revision - 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });

    const listing = cli({ action: "list" }, "browser_popup");
    const list = await host.request();
    expect(list).toMatchObject({ method: "popup_list", params: {} });
    expect(list.params).toEqual({});
    expect(await bounded(state())).toEqual(before);
    const listingResult = { popups: [record], selectedPopupId: null, lastNotice };
    await respond(list, listingResult);
    const listed = await listing;
    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(listed.stdout)).toEqual(listingResult);
    const readingNotice = mcp.callTool({ name: "browser_popup", arguments: { action: "list" } });
    const noticeRequest = await host.request();
    expect(noticeRequest).toMatchObject({ method: "popup_list", params: {} });
    await respond(noticeRequest, listingResult);
    const noticeReply = await readingNotice;
    expect(noticeReply.isError).not.toBe(true);
    expect(noticeReply.structuredContent).toEqual(listingResult);

    const selecting = mcp.callTool({ name: "browser_popup", arguments: { action: "select", popupId, expectedRevision: before.revision } });
    const select = await host.request();
    expect(select).toMatchObject({ method: "popup_select", params: { popupId } });
    expect(select.params).toEqual({ popupId });
    await respond(select, { selectedPopupId: popupId });
    expect((await selecting).structuredContent).toEqual({ selectedPopupId: popupId });

    const clicking = cli({ popupId, operation: "pointer", input: { phase: "down", x: 20.5, y: 30, button: "left" } });
    const click = await host.request();
    expect(click).toMatchObject({ method: "pointer", params: { popupId, phase: "down", x: 20.5, y: 30, button: "left" } });
    expect(click.params).not.toHaveProperty("id");
    await respond(click, { handled: true });
    expect(await clicking).toMatchObject({ code: 0, stderr: "" });
    for (const input of [{ action: "preedit", text: "日本😀", cursor: 4 }, { action: "commit", text: "日本語😀" }]) {
      const composing = mcp.callTool({ name: "embed_browser", arguments: { popupId, operation: "ime", input } });
      const composition = await host.request();
      expect(composition).toMatchObject({ method: "ime", params: { popupId, ...input } });
      await respond(composition, { handled: true });
      expect((await composing).isError).not.toBe(true);
    }
    const typing = engine.call("embed_browser", { popupId, operation: "key", input: { phase: "down", key: "Enter" } });
    const key = await host.request();
    const closing = cli({ action: "close", popupId }, "browser_popup");
    const close = await host.request();
    expect(close).toMatchObject({ method: "popup_close", params: { popupId } });
    expect(await bounded(state())).toEqual(before);
    await respond(close, { requested: true, popupId });
    const closed = await bounded(closing);
    expect(closed).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(closed.stdout)).toEqual({ requested: true, popupId });
    await respond(key, { handled: true });
    await typing;

    const returning = cli({ action: "select", popupId: null }, "browser_popup");
    const canvas = await host.request();
    expect(canvas).toMatchObject({ method: "popup_select", params: { popupId: null } });
    await respond(canvas, { selectedPopupId: null });
    expect(JSON.parse((await returning).stdout)).toEqual({ selectedPopupId: null });
    const inspecting = mcp.callTool({ name: "embed_browser", arguments: { popupId, operation: "inspect" } });
    const inspect = await host.request();
    expect(inspect).toMatchObject({ method: "popup_inspect", params: { popupId } });
    await respond(inspect, { popupId, title: record.title, uri: record.uri, ready: true, viewport: { width: 600, height: 400, dpr: 1 } });
    expect((await inspecting).structuredContent).toMatchObject({ popupId, title: record.title });
    const capturing = mcp.callTool({ name: "embed_browser", arguments: { popupId, operation: "screenshot" } });
    const capture = await host.request();
    expect(capture).toMatchObject({ method: "popup_screenshot", params: { popupId } });
    await respond(capture, screenshot);
    const captured = await capturing;
    expect(captured.isError).not.toBe(true);
    const png = z.object({ type: z.literal("image"), data: z.string(), mimeType: z.literal("image/png") }).parse(
      z.array(z.unknown()).parse(captured.content).find(item => typeof item === "object" && item !== null && "type" in item && item.type === "image"));
    expect(Buffer.from(png.data, "base64")).toEqual(Buffer.from(image, "base64"));
    expect(captured.structuredContent).not.toHaveProperty("data");
    expect(await state()).toEqual(before);
  }, 15_000);

  test("popup target errors survive transport and a lost close acknowledgement is never replayed", async () => {
    const before = await state(), popupId = randomUUID();
    for (const code of ["STALE_VIEW", "POPUP_NOT_SELECTED"]) {
      const typing = mcp.callTool({ name: "embed_browser", arguments: { popupId, operation: "key", input: { phase: "down", key: "a" } } });
      const request = await host.request();
      await completion.call("ui.browser_result", { requestId: request.requestId, hostToken: request.hostToken, error: { code, message: "The captured popup target is no longer eligible" } });
      const rejected = await typing;
      expect(rejected.isError).toBe(true); expect(JSON.stringify(rejected.content)).toContain(code);
    }
    const expired = engine.call("browser_popup", { action: "close", popupId }).catch(error => error);
    const gone = await host.request();
    await completion.call("ui.browser_result", { requestId: gone.requestId, hostToken: gone.hostToken, error: { code: "NOT_FOUND", message: "This popup has already closed" } });
    expect(await expired).toMatchObject({ code: "NOT_FOUND" });
    const closing = engine.call("browser_popup", { action: "close", popupId }).catch(error => error);
    const old = await host.request();
    host.socket.destroy();
    expect(await bounded(closing)).toMatchObject({ code: "BROWSER_DISCONNECTED", message: expect.stringContaining("outcome is unknown") });
    await expect(engine.call("browser_popup", { action: "list" })).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
    host = await reverseHost(socket); hostSockets.push(host.socket);
    const listing = engine.call("browser_popup", { action: "list" });
    const list = await host.request();
    expect(list).toMatchObject({ method: "popup_list", params: {} });
    expect(list.requestId).not.toBe(old.requestId);
    await expect(respond(old, { requested: true, popupId })).rejects.toMatchObject({ code: "BROWSER_HOST_MISMATCH" });
    await respond(list, { popups: [], selectedPopupId: null, lastNotice: null });
    await expect(listing).resolves.toEqual({ popups: [], selectedPopupId: null, lastNotice: null });
    expect(await state()).toEqual(before);
  });
});
