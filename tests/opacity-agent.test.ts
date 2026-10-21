import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EngineClient, RemoteError, projectRoot } from "../agent/client";

const markerSchema = z.object({ previewId: z.string(), opacity: z.number(), revision: z.number() });
const previewSchema = z.object({ previewId: z.string(), opacityPreview: markerSchema.nullable(), revision: z.number() });
const elementSchema = z.object({ id: z.string(), type: z.string(), opacity: z.number(), x: z.number(), isDeleted: z.boolean() }).passthrough();
const stateSchema = z.object({
  revision: z.number(), dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(),
  document: z.object({ elements: z.array(elementSchema) }).passthrough(),
  ui: z.object({ opacityPreview: markerSchema.nullable(), selectedIds: z.array(z.string()), style: z.object({ opacity: z.number() }) }),
  layers: z.array(z.object({ id: z.string(), version: z.string() })),
});
const responseSchema = z.object({ id: z.number(), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string() }).optional() });

test("persistent CLI opacity previews publish to MCP without history edits and preserve ownership, guarded commits and disconnect cleanup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-opacity-agent-"));
  const socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"), CUTBOARD_NO_NOTIFICATIONS: "1" };
  const daemon = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], {
    cwd: directory, env: environment, stdout: "ignore", stderr: "pipe",
  });
  const mcp = new Client({ name: "opacity-test", version: "1.0.0" });
  let inspector: EngineClient | undefined;
  let owner: ReturnType<typeof Bun.spawn<"pipe", "pipe", "pipe">> | undefined;
  let input: ReturnType<typeof createInterface> | undefined;
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      inspector = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (inspector) break;
      if (daemon.exitCode !== null) throw new Error(await new Response(daemon.stderr).text());
      await Bun.sleep(25);
    }
    if (!inspector) throw new Error("Opacity fixture daemon did not start");
    const rpc = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "rpc"], {
      cwd: directory, env: environment, stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    owner = rpc;
    const errors = new Response(rpc.stderr).text();
    const chunks = async function* () {
      const reader = rpc.stdout.getReader();
      try { while (true) { const chunk = await reader.read(); if (chunk.done) return; yield chunk.value; } }
      finally { reader.releaseLock(); }
    };
    input = createInterface({ input: Readable.from(chunks()) });
    const lines = input[Symbol.asyncIterator]();
    let sequence = 0;
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      const id = ++sequence;
      rpc.stdin.write(`${JSON.stringify({ id, method, params })}\n`); rpc.stdin.flush();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const line = await Promise.race([lines.next(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(`Opacity RPC timed out: ${method}`)), 10_000); })]);
        if (line.done) throw new Error(`Opacity RPC ended unexpectedly: ${await errors}`);
        const reply = responseSchema.parse(JSON.parse(line.value));
        expect(reply.id).toBe(id);
        if (reply.error) throw new RemoteError(reply.error.code, reply.error.message);
        return reply.result;
      } finally { clearTimeout(timeout); }
    };
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory, env: environment, stderr: "pipe" }));
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await mcp.callTool({ name, arguments: args });
      assert(!result.isError, JSON.stringify(result.content));
      return result.structuredContent;
    };
    const state = async () => stateSchema.parse(await tool("get_state"));
    const opacity = (value: z.infer<typeof stateSchema>, id: string) => {
      const element = value.document.elements.find(element => element.id === id && !element.isDeleted);
      assert(element, `Missing live opacity fixture ${id}`);
      return element.opacity;
    };

    const listed = await mcp.listTools(), advertised = ToolSchema.parse(listed.tools.find(tool => tool.name === "preview_opacity"));
    const manifest = z.object({ commands: z.array(ToolSchema) }).parse(await call("commands"));
    expect(advertised).toEqual(ToolSchema.parse(manifest.commands.find(tool => tool.name === "preview_opacity")));
    expect(advertised.inputSchema.type).toBe("object"); expect(advertised.inputSchema.additionalProperties).toBe(false);
    expect(advertised.inputSchema.required).toContain("previewId"); expect(advertised.inputSchema.required).toContain("opacity");
    const missingRevision = await mcp.callTool({ name: "preview_opacity", arguments: { previewId: "invalid", opacity: 40 } });
    expect(missingRevision.isError).toBe(true); expect(JSON.stringify(missingRevision.content)).toContain("INVALID_PARAMS");
    await call("create_elements", { elements: [
      { id: "box", type: "rectangle", x: 100, y: 100, width: 180, height: 100, label: { text: "Shared opacity" } },
      { id: "untouched", type: "ellipse", x: 400, y: 100, width: 80, height: 60 },
    ] });
    await call("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 600, y: 100, width: 80, height: 60 }] });
    await call("undo"); await call("select", { ids: ["box"] }); await call("save");
    const before = await state(), saved = await readFile(file, "utf8"), selected = before.ui.selectedIds;
    const label = before.document.elements.find(element => element.type === "text");
    assert(label);
    expect([before.dirty, before.canUndo, before.canRedo]).toEqual([false, true, true]);

    const preview = previewSchema.parse(await call("preview_opacity", { previewId: "cli-drag", opacity: 40, expectedRevision: before.revision, expectedSelection: selected }));
    expect(preview.opacityPreview).toEqual({ previewId: "cli-drag", opacity: 40, revision: preview.revision });
    const shown = await state();
    expect(shown.ui.opacityPreview).toEqual(preview.opacityPreview); expect(shown.document).toEqual(before.document);
    expect([shown.dirty, shown.canUndo, shown.canRedo, shown.ui.style.opacity]).toEqual([false, before.canUndo, before.canRedo, before.ui.style.opacity]);
    for (const id of ["box", label.id]) expect(shown.layers.find(layer => layer.id === id)?.version).not.toBe(before.layers.find(layer => layer.id === id)?.version);
    expect(shown.layers.find(layer => layer.id === "untouched")).toEqual(before.layers.find(layer => layer.id === "untouched"));
    expect(await readFile(file, "utf8")).toBe(saved);
    expect(z.object({ elements: z.array(elementSchema) }).parse(await tool("get_scene")).elements.find(element => element.id === "box")?.opacity).toBe(100);
    const foreignCancel = previewSchema.parse(await tool("preview_opacity", { previewId: "cli-drag", opacity: null }));
    expect(foreignCancel).toEqual(preview); expect((await state()).ui.opacityPreview).toEqual(preview.opacityPreview);

    await call("run_action", { name: "changeOpacity", data: 40, expectedRevision: preview.revision, expectedSelection: selected });
    const committed = await state();
    expect(committed.ui.opacityPreview).toBeNull(); expect(committed.dirty).toBe(true); expect(committed.canRedo).toBe(false);
    expect([opacity(committed, "box"), opacity(committed, label.id), opacity(committed, "untouched")]).toEqual([40, 40, 100]);
    await tool("undo");
    const undone = await state();
    expect([opacity(undone, "box"), opacity(undone, label.id), opacity(undone, "untouched")]).toEqual([100, 100, 100]);
    expect(undone.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(true); expect(undone.canRedo).toBe(true);
    await tool("redo");
    const redone = await state(); expect([opacity(redone, "box"), opacity(redone, label.id)]).toEqual([40, 40]);

    const stale = previewSchema.parse(await call("preview_opacity", { previewId: "stale-drag", opacity: 20, expectedRevision: redone.revision, expectedSelection: selected }));
    await tool("update_elements", { updates: [{ id: "box", fields: { x: 333, customData: { writer: "foreign MCP" } } }] });
    const foreign = await state(); expect(foreign.ui.opacityPreview).toBeNull();
    await assert.rejects(call("run_action", { name: "changeOpacity", data: 20, expectedRevision: stale.revision, expectedSelection: selected }), { code: "REVISION_CONFLICT" });
    expect((await state()).document).toEqual(foreign.document);
    expect(foreign.document.elements.find(element => element.id === "box")).toMatchObject({ x: 333, opacity: 40, customData: { writer: "foreign MCP" } });
    expect(await readFile(file, "utf8")).toBe(saved);

    const disconnect = previewSchema.parse(await call("preview_opacity", { previewId: "disconnect", opacity: 70, expectedRevision: foreign.revision, expectedSelection: selected }));
    expect((await state()).ui.opacityPreview).toEqual(disconnect.opacityPreview);
    rpc.stdin.end(); expect(await rpc.exited).toBe(0); expect(await errors).toBe("");
    let released = await state();
    for (let attempt = 0; released.ui.opacityPreview && attempt < 100; attempt++) { await Bun.sleep(10); released = await state(); }
    expect(released.ui.opacityPreview).toBeNull(); expect(released.document).toEqual(foreign.document);
    expect([released.dirty, released.canUndo, released.canRedo]).toEqual([foreign.dirty, foreign.canUndo, foreign.canRedo]);
    expect(released.layers).toEqual(foreign.layers); expect(await readFile(file, "utf8")).toBe(saved);
  } finally {
    await mcp.close(); inspector?.close(); input?.close();
    if (owner?.exitCode === null) owner.kill();
    if (owner) await owner.exited;
    if (daemon.exitCode === null) daemon.kill();
    await daemon.exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
