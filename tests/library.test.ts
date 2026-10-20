import { expect, test } from "bun:test";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { LibraryStore } from "../engine/library";
import { DocumentStore } from "../engine/document";
import { createNativeCanvas, isArrowElement, isTextElement } from "../engine/upstream";
import { EngineClient, projectRoot } from "../agent/client";

async function boundFixture() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80 },
    { id: "right", type: "ellipse", x: 300, y: 0, width: 120, height: 80 },
  ] });
  await store.execute("connect", { fromId: "left", toId: "right", label: "Relationship" });
  await store.execute("add_text", { text: "Container", containerId: "left" });
  await store.execute("group", { ids: store.document.elements.map(element => element.id) });
  return store;
}

test("persistent library uses canonical files, preserves bindings, and inserts multiple independent items", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-library-"));
  try {
    const library = new LibraryStore(join(directory, "saved")), fixture = await boundFixture();
    const first = await library.add({ elements: fixture.document.elements, files: {}, name: "Bound diagram" });
    const repeated = await library.add({ elements: fixture.document.elements, files: {}, name: "Duplicate" });
    expect(repeated.id).toBe(first.id); expect(repeated.added).toBe(0); expect(repeated.libraryRevision).toBe(first.libraryRevision);
    const other = new DocumentStore(); await other.execute("create_elements", { elements: [{ id: "second", type: "diamond", x: 0, y: 0, width: 90, height: 70 }] });
    const second = await library.add({ elements: other.document.elements, files: {}, name: "Other item" });
    const reopened = new LibraryStore(library.root); expect((await reopened.get()).items.map(item => item.name)).toEqual(["Other item", "Bound diagram"]);
    const selected = await reopened.selection([first.id, second.id]);
    expect(new Set(selected.elements.map(element => element.id)).size).toBe(selected.elements.length);
    expect(selected.elements.some(element => element.id === "left")).toBe(false);
    const map = new Map(selected.elements.map(element => [element.id, element]));
    const arrow = selected.elements.find(isArrowElement)!; expect(map.has(arrow.startBinding!.elementId)).toBe(true); expect(map.has(arrow.endBinding!.elementId)).toBe(true);
    const text = selected.elements.find(element => isTextElement(element) && element.originalText === "Container");
    if (!text || !isTextElement(text) || !text.containerId) throw new Error("Missing duplicated bound text.");
    expect(map.get(text.containerId)!.boundElements).toContainEqual({ id: text.id, type: "text" });
    expect(new Set(selected.elements.filter(element => element.groupIds.length).flatMap(element => element.groupIds)).size).toBe(1);
    expect(selected.elements.find(element => element.type === "diamond")!.x).toBeGreaterThan(Math.max(...selected.elements.filter(element => element.type !== "diamond").map(element => element.x)));
    const exported = join(directory, "export.excalidrawlib"); await library.export(exported);
    const data = JSON.parse(await readFile(exported, "utf8")); expect(data.type).toBe("excalidrawlib"); expect(data.version).toBe(2); expect(data.libraryItems).toHaveLength(2);
    expect((await library.import(exported)).added).toBe(0);
    expect((await lstat(library.root)).mode & 0o777).toBe(0o700); expect((await lstat(library.path)).mode & 0o777).toBe(0o600);
    await library.remove([first.id]); expect((await new LibraryStore(library.root).get()).items.map(item => item.id)).toEqual([second.id]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("legacy migration is lossless and a removed migrated item stays removed after reopening", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-library-migration-"));
  try {
    const library = new LibraryStore(join(directory, "saved")), fixture = await boundFixture();
    const legacy = [{ id: "legacy-item", name: "Kept name", created: 123, elements: fixture.document.elements, vendor: { preserved: true } }];
    expect((await library.migrate(legacy, {})).added).toBe(1);
    const item = (await library.get()).items[0]!; expect(item.id).toBe("legacy-item"); expect(item.name).toBe("Kept name"); expect(Reflect.get(item, "vendor")).toEqual({ preserved: true });
    await library.remove([item.id]); expect((await new LibraryStore(library.root).migrate(legacy, {})).added).toBe(0); expect((await library.get()).items).toEqual([]);
    const versionOne = join(directory, "v1.excalidrawlib"); await writeFile(versionOne, JSON.stringify({ type: "excalidrawlib", version: 1, library: [fixture.document.elements] }));
    expect((await library.import(versionOne)).added).toBe(1);
    const before = await readFile(library.path, "utf8");
    const invalid = join(directory, "invalid.excalidrawlib"); await writeFile(invalid, JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: [{ elements: [{ type: "rectangle" }] }] }));
    await expect(library.import(invalid)).rejects.toThrow(); expect(await readFile(library.path, "utf8")).toBe(before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("image libraries keep distinct bytes when separate items reuse the same file identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-library-images-"));
  try {
    const library = new LibraryStore(join(directory, "saved"));
    const items = [];
    for (const color of ["#ff0000", "#0000ff"]) {
      const canvas = createNativeCanvas(2, 2); canvas.getContext("2d").fillStyle = color; canvas.getContext("2d").fillRect(0, 0, 2, 2);
      const store = new DocumentStore(); await store.execute("paste_image", { data: canvas.toBuffer("image/png").toString("base64"), mimeType: "image/png" });
      const image = store.document.elements[0]!;
      if (image.type !== "image" || !image.fileId) throw new Error("Missing image fixture.");
      const file = store.document.files[image.fileId]!;
      items.push({ id: "same-item", name: color, status: "unpublished", created: 1, elements: [{ ...image, id: "same-image", fileId: "same-file", versionNonce: 100 }], files: { "same-file": { ...file, id: "same-file" } } });
    }
    const path = join(directory, "images.excalidrawlib"); await writeFile(path, JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: items }));
    expect((await library.import(path)).added).toBe(2);
    const saved = await library.get(); expect(new Set(saved.items.map(item => item.id)).size).toBe(2);
    const selection = await library.selection(saved.items.map(item => item.id));
    expect(Object.keys(selection.files)).toHaveLength(2);
    expect(new Set(selection.elements.flatMap(element => element.type === "image" ? [element.fileId] : [])).size).toBe(2);
    const exported = join(directory, "export.excalidrawlib"); await library.export(exported);
    const fresh = new LibraryStore(join(directory, "fresh")); await fresh.import(exported);
    expect(Object.values((await fresh.selection((await fresh.get()).items.map(item => item.id))).files).map(file => file.dataURL).sort()).toEqual(Object.values(selection.files).map(file => file.dataURL).sort());
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("separate processes merge concurrent library writes without losing either catalog", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-library-race-"));
  try {
    const root = join(directory, "saved");
    const fixture = await boundFixture();
    const environment = Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    const processes = await Promise.all(["first", "second"].map(async name => {
      const path = join(directory, `${name}.excalidrawlib`);
      await writeFile(path, JSON.stringify({ type: "excalidrawlib", version: 2, libraryItems: Array.from({ length: 15 }, (_, index) => ({ id: `${name}-${index}`, elements: [{ ...fixture.document.elements[0], id: `${name}-${index}`, boundElements: [], groupIds: [], versionNonce: index }] })) }));
      const script = `import {LibraryStore} from ${JSON.stringify(join(projectRoot, "engine/library.ts"))}; await new LibraryStore(process.env.LIBRARY_ROOT).import(process.env.LIBRARY_INPUT); process.exit(0);`;
      return Bun.spawn([process.execPath, "--eval", script], { cwd: projectRoot, env: { ...environment, LIBRARY_ROOT: root, LIBRARY_INPUT: path }, stdout: "ignore", stderr: "pipe" });
    }));
    for (const child of processes) {
      const error = await new Response(child.stderr).text(); if (await child.exited !== 0) throw new Error(error);
    }
    expect((await new LibraryStore(root).get()).items).toHaveLength(30);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);

test("live document daemons share library changes without scene history and migrate legacy items only once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-library-daemons-"));
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const processes: ReturnType<typeof Bun.spawn>[] = [], clients: EngineClient[] = [];
  let subscription: ReturnType<typeof createConnection> | undefined;
  async function start(name: string, file: string) {
    const socket = join(directory, `${name}.sock`);
    const child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { env: environment, stdout: "ignore", stderr: "pipe" });
    processes.push(child);
    for (let attempt = 0; attempt < 100; attempt++) {
      const client = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (client) { clients.push(client); return { client, child, socket }; }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
      await Bun.sleep(25);
    }
    throw new Error("Shared library test daemon did not start.");
  }
  const stateSchema = z.object({ revision: z.number(), ui: z.object({ libraryRevision: z.string().min(1) }), dirty: z.boolean(), canUndo: z.boolean() });
  const librarySchema = z.object({ libraryRevision: z.string(), items: z.array(z.object({ id: z.string(), name: z.string() })) });
  try {
    const fixture = await boundFixture(), firstFile = join(directory, "first.excalidraw"), secondFile = join(directory, "second.excalidraw");
    const legacy = { id: "legacy-bound-diagram", name: "Migrated diagram", created: 123, elements: fixture.document.elements };
    await writeFile(firstFile, JSON.stringify({ ...fixture.document, cutboardLibrary: [legacy] }));
    const first = await start("first", firstFile), second = await start("second", secondFile);
    const migrated = librarySchema.parse(await second.client.call("library_get"));
    expect(migrated.items.map(item => item.id)).toEqual([legacy.id]);
    expect(stateSchema.parse(await first.client.call("get_state"))).toMatchObject({ dirty: false, canUndo: false });
    subscription = createConnection(second.socket);
    const lines = createInterface({ input: subscription })[Symbol.asyncIterator]();
    const next = () => new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No library subscription update arrived.")), 5000);
      void lines.next().then(line => { if (line.done) throw new Error("Library subscription closed."); resolve(JSON.parse(line.value)); }).catch(reject).finally(() => clearTimeout(timer));
    });
    await once(subscription, "connect"); subscription.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    const initial = z.object({ result: stateSchema }).parse(await next()).result;
    const before = await first.client.call("get_scene");
    const added = z.object({ id: z.string() }).parse(await first.client.call("library_add", { ids: ["right"], name: "Shared ellipse" }));
    expect(await first.client.call("get_scene")).toMatchObject(z.object({ elements: z.array(z.unknown()) }).parse(before));
    expect(stateSchema.parse(await first.client.call("get_state"))).toMatchObject({ dirty: false, canUndo: false });
    const changed = z.object({ event: z.literal("patch"), patch: stateSchema.extend({
      document: z.object({ elements: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }) }),
      layers: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }),
    }) }).parse(await next()).patch;
    expect(changed.ui.libraryRevision).not.toBe(initial.ui.libraryRevision);
    expect(changed.document.elements).toEqual({ upsert: [], removed: [] }); expect(changed.layers).toEqual({ upsert: [], removed: [] });
    expect(changed.dirty).toBe(false); expect(changed.canUndo).toBe(false);
    const shared = librarySchema.parse(await second.client.call("library_get"));
    expect(shared.libraryRevision).toBe(changed.ui.libraryRevision); expect(shared.items.map(item => item.id)).toContain(added.id);
    await second.client.call("library_insert", { ids: [legacy.id, added.id], x: 100, y: 200 });
    const inserted = z.object({ elements: z.array(z.object({ id: z.string(), type: z.string() })) }).parse(await second.client.call("get_scene"));
    expect(inserted.elements.length).toBe(fixture.document.elements.length + 1); expect(inserted.elements.some(element => element.type === "arrow")).toBe(true);
    await second.client.call("undo"); expect(z.object({ elements: z.array(z.unknown()) }).parse(await second.client.call("get_scene")).elements).toEqual([]);
    await first.client.call("library_remove", { id: legacy.id });
    expect(stateSchema.parse(await first.client.call("get_state"))).toMatchObject({ dirty: false, canUndo: false });
    first.client.close(); first.child.kill(); await first.child.exited;
    const restarted = await start("first-restarted", firstFile);
    expect(librarySchema.parse(await restarted.client.call("library_get")).items.map(item => item.id)).toEqual([added.id]);
    expect(stateSchema.parse(await restarted.client.call("get_state"))).toMatchObject({ dirty: false, canUndo: false });
    expect(JSON.parse(await readFile(firstFile, "utf8")).cutboardLibrary).toHaveLength(1);
  } finally {
    subscription?.destroy(); clients.forEach(client => client.close());
    processes.forEach(child => { if (child.exitCode === null) child.kill(); });
    await Promise.all(processes.map(child => child.exited));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
