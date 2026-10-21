import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client";

const pathResult = z.object({ path: z.string() });
const projectResult = pathResult.extend({ pages: z.array(z.object({ name: z.string(), path: z.string() })) });
const stateSchema = z.object({
  filePath: z.string(), revision: z.number(), dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(),
  document: z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() }).passthrough()) }).passthrough(),
  ui: z.object({ editingTextId: z.string().optional(), textSessionId: z.string().optional() }),
});

test("CLI/MCP project operations preserve an owned draft and target independent page histories", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-project-agent-"));
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"), CUTBOARD_NO_NOTIFICATIONS: "1" };
  const children: ReturnType<typeof Bun.spawn>[] = [], clients: EngineClient[] = [];
  const file = join(directory, "current.excalidraw"), socket = join(directory, "current.sock");
  const mcp = new Client({ name: "project-test", version: "1.0.0" });
  async function start(path: string, name: string) {
    const socket = join(directory, `${name}.sock`);
    const child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", path], {
      cwd: directory, env: environment, stdout: "ignore", stderr: "pipe",
    });
    children.push(child);
    for (let attempt = 0; attempt < 200; attempt++) {
      const client = await EngineClient.connect({ socket, file: path, start: false }).catch(() => null);
      if (client) { clients.push(client); return client; }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
      await Bun.sleep(25);
    }
    throw new Error(`Project fixture did not start: ${path}`);
  }
  async function cli(method: string, params: Record<string, unknown>, path = file, selectedSocket = socket) {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", selectedSocket, "--file", path, "--no-start", "--json", "call", method, JSON.stringify(params)], {
      cwd: directory, env: environment, stdout: "pipe", stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    assert.equal(exitCode, 0, stderr);
    return JSON.parse(stdout) as unknown;
  }
  try {
    const current = await start(file, "current");
    await mcp.connect(new StdioClientTransport({ command: process.execPath,
      args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"],
      cwd: directory, env: environment, stderr: "pipe" }));
    const listed = await mcp.listTools();
    for (const name of ["project_list", "project_create", "page_create"]) expect(listed.tools.some(tool => tool.name === name)).toBe(true);
    await current.call("create_elements", { elements: [{ id: "kept", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] });
    await current.call("create_elements", { elements: [{ id: "redo", type: "ellipse", x: 200, y: 0, width: 80, height: 60 }] });
    await current.call("undo");
    const session = z.object({ sessionId: z.string() }).parse(await current.call("begin_text_edit", { x: 20, y: 120 }));
    await current.call("update_text", { sessionId: session.sessionId, text: "Keep this draft" });
    const before = stateSchema.parse(await current.call("get_state"));
    expect(before.ui.textSessionId).toBe(session.sessionId);
    expect(before.dirty).toBe(true);
    expect(before.canRedo).toBe(true);

    const project = join(directory, "Offline 日本");
    expect(pathResult.parse(await cli("project_create", { path: "Offline 日本" })).path).toBe(project);
    const first = join(project, "First page.excalidraw"), second = join(project, "Second page.excalidraw");
    expect(pathResult.parse(await cli("page_create", { path: "Offline 日本/First page.excalidraw" })).path).toBe(first);
    const created = await mcp.callTool({ name: "page_create", arguments: { path: "Offline 日本/Second page.excalidraw" } });
    expect(created.isError).not.toBe(true);
    expect(pathResult.parse(created.structuredContent).path).toBe(second);
    const result = await mcp.callTool({ name: "project_list", arguments: { path: "Offline 日本" } });
    expect(projectResult.parse(result.structuredContent)).toEqual({ path: project, pages: [
      { name: "First page.excalidraw", path: first }, { name: "Second page.excalidraw", path: second },
    ] });
    const blank = await readFile(first, "utf8");
    const conflict = await mcp.callTool({ name: "page_create", arguments: { path: first } });
    expect(conflict.isError).toBe(true); expect(JSON.stringify(conflict.content)).toContain("FILE_EXISTS");
    const owned = await mcp.callTool({ name: "page_create", arguments: { path: file } });
    expect(owned.isError).toBe(true); expect(JSON.stringify(owned.content)).toContain("DOCUMENT_BUSY");
    expect(await Bun.file(file).exists()).toBe(false);
    await assert.rejects(current.call("project_create", { path: join(directory, "missing/project") }), { code: "NOT_FOUND" });
    await assert.rejects(current.call("project_list", { path: project, expectedRevision: before.revision - 1 }), { code: "REVISION_CONFLICT" });
    const forbidden = join(project, "Never created.excalidraw");
    await assert.rejects(current.call("batch", { commands: [
      { method: "create_elements", params: { elements: [{ id: "never", type: "rectangle", x: 0, y: 0, width: 20, height: 20 }] } },
      { method: "page_create", params: { path: forbidden } },
    ] }), { code: "INVALID_PARAMS" });
    expect(await Bun.file(forbidden).exists()).toBe(false);
    expect(await readFile(first, "utf8")).toBe(blank);
    expect(stateSchema.parse(await current.call("get_state"))).toEqual(before);
    await current.call("update_text", { sessionId: session.sessionId, text: "Owner can still type" });
    await current.call("finish_text_edit", { sessionId: session.sessionId, cancel: true });
    await current.call("redo");
    expect(stateSchema.parse(await current.call("get_state")).document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);

    const a = await start(first, "first"), b = await start(second, "second");
    await cli("create_elements", { elements: [{ id: "only-first", type: "rectangle", x: 10, y: 10, width: 80, height: 60 }] }, first, join(directory, "first.sock"));
    await b.call("create_elements", { elements: [{ id: "only-second", type: "ellipse", x: 200, y: 10, width: 80, height: 60 }] });
    await a.call("save"); await b.call("save");
    const secondBefore = stateSchema.parse(await b.call("get_state"));
    await cli("undo", {}, first, join(directory, "first.sock"));
    expect(stateSchema.parse(await a.call("get_state")).document.elements.find(element => element.id === "only-first")?.isDeleted).toBe(true);
    expect(stateSchema.parse(await b.call("get_state"))).toEqual(secondBefore);
    await a.call("redo");
    expect(stateSchema.parse(await a.call("get_state")).document.elements.find(element => element.id === "only-first")?.isDeleted).toBe(false);
    expect(JSON.parse(await readFile(first, "utf8")).elements.map((element: { id: string }) => element.id)).toEqual(["only-first"]);
    expect(JSON.parse(await readFile(second, "utf8")).elements.map((element: { id: string }) => element.id)).toEqual(["only-second"]);
  } finally {
    await mcp.close();
    clients.forEach(client => client.close());
    children.forEach(child => { if (child.exitCode === null) child.kill(); });
    await Promise.all(children.map(child => child.exited));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
