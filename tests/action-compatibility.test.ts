import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { decodePngMetadata } from "@excalidraw/excalidraw/data/image";
import { DocumentStore } from "../engine/document";
import { documentBackground } from "../engine/render";
import { searchDocument, documentStats } from "../engine/query";
import { convertToExcalidrawElements, createNativeCanvas, newElementWith } from "../engine/upstream";
import type { ExcalidrawElement, Radians } from "../engine/upstream";

const directory = await mkdtemp(join(tmpdir(), "cutboard-actions-"));
afterAll(() => rm(directory, { recursive: true, force: true }));
const rectangle = (id: string, x = 0, y = 0) => ({ id, type: "rectangle", x, y, width: 100, height: 80 });
const action = (store: DocumentStore, name: string, data?: unknown) => store.execute("run_action", { name, data });

async function png(store: DocumentStore) {
  const exported = await store.execute("export_file", { format: "png" }) as { data: string };
  const bytes = Buffer.from(exported.data, "base64");
  const image = await loadImage(bytes);
  const context = createNativeCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return { bytes, width: image.width, height: image.height, corner: [...context.getImageData(0, 0, 1, 1).data] };
}

describe("upstream action compatibility", () => {
  test("discovery covers the pinned action contract and marks unavailable remote effects", async () => {
    const source = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/actions/types.ts", import.meta.url)).text();
    const union = source.split("export type ActionName =")[1]!.split(";")[0]!;
    const declared = [...union.matchAll(/"([^"]+)"/g)].map(match => match[1]!);
    const store = new DocumentStore();
    const { actions } = await store.execute("get_actions") as { actions: { name: string; available?: boolean }[] };
    const names = new Set(actions.map(item => item.name));
    expect(declared.filter(name => !names.has(name))).toEqual([]);
    expect(actions.find(item => item.name === "goToCollaborator")?.available).toBe(false);
  });

  test("group selection and container identity survive successive upstream actions", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 200)] });
    await action(store, "group");
    expect(store.document.elements.every(element => element.groupIds.length === 1)).toBe(true);
    await action(store, "ungroup");
    expect(store.document.elements.every(element => element.groupIds.length === 0)).toBe(true);

    const wrapped = new DocumentStore();
    await wrapped.execute("create_elements", { elements: [{ id: "diamond", type: "diamond", x: 0, y: 0, width: 180, height: 100, label: { text: "Original container" } }] });
    const originalIds = wrapped.document.elements.map(element => element.id);
    const label = wrapped.document.elements.find(element => element.type === "text")!;
    await action(wrapped, "toggleWrap");
    expect(wrapped.document.elements.find(element => element.id === "diamond")).toMatchObject({ isDeleted: false, boundElements: [] });
    expect(wrapped.document.elements.find(element => element.id === label.id)).toMatchObject({ containerId: null });
    await action(wrapped, "toggleWrap");
    expect(wrapped.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(originalIds);
    expect(wrapped.document.elements.find(element => element.id === label.id)).toMatchObject({ containerId: "diamond" });
  });

  test("navigation and selection do not dirty a saved drawing or consume content undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a")] });
    await store.execute("save", { path: join(directory, "navigation.excalidraw") });
    await action(store, "zoomIn");
    const zoom = store.ui.zoom;
    await action(store, "selectAll");
    expect(store.dirty).toBe(false);
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(0);
    expect(store.ui.zoom).toBe(zoom);
  });

  test("invalid action results roll back scene, selection, revision and redo history", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 200)] });
    await action(store, "changeOpacity", 40);
    await store.execute("undo");
    await store.execute("select", { ids: [] });
    const document = structuredClone(store.document);
    const ui = structuredClone(store.ui);
    const revision = store.revision;
    await expect(action(store, "changeOpacity", -5)).rejects.toThrow();
    expect(store.document).toEqual(document);
    expect(store.ui).toEqual(ui);
    expect(store.revision).toBe(revision);
    await store.execute("redo");
    expect(store.document.elements.every(element => element.opacity === 40)).toBe(true);
    const before = structuredClone(store.document);
    await expect(action(store, "changeViewBackgroundColor", { zoom: { value: 0 } })).rejects.toThrow();
    expect(store.document).toEqual(before);
  });

  test("clipboard actions return native effects and retain image files across document actions", async () => {
    const store = new DocumentStore();
    await store.execute("add_text", { text: "Copied by the agent", x: 0, y: 0 });
    const copied = await action(store, "copyText") as { text: string };
    expect(copied.text).toBe("Copied by the agent");
    const image = createNativeCanvas(8, 8);
    image.getContext("2d").fillStyle = "#00ff00";
    image.getContext("2d").fillRect(0, 0, 8, 8);
    const path = join(directory, "green.png");
    await Bun.write(path, await image.encode("png"));
    await store.execute("add_image", { path, x: 200, y: 0 });
    const files = structuredClone(store.document.files);
    await action(store, "changeOpacity", 50);
    expect(store.document.files).toEqual(files);
    const exported = await action(store, "copyAsPng") as { mimeType: string; data: string; clipboard: { data: string } };
    expect(exported.mimeType).toBe("image/png");
    expect(exported.clipboard.data).toBe(exported.data);
    expect((await loadImage(Buffer.from(exported.data, "base64"))).width).toBeGreaterThan(0);
    await store.execute("undo");
    expect(store.document.files).toEqual(files);
    expect(store.document.elements.find(element => element.type === "image")!.opacity).toBe(100);
  });

  test("export setting actions change dimensions, transparency, metadata and export theme", async () => {
    const store = new DocumentStore();
    store.document.vendor = { preserve: true };
    await store.execute("create_elements", { elements: [{ ...rectangle("a"), roughness: 0, fillStyle: "solid", backgroundColor: "#ff0000", strokeColor: "transparent" }] });
    const original = await png(store);
    await action(store, "changeExportScale", 2);
    const scaled = await png(store);
    expect(scaled.width).toBe(original.width * 2);
    expect(scaled.height).toBe(original.height * 2);
    await action(store, "changeExportBackground", false);
    expect((await png(store)).corner[3]).toBe(0);
    await action(store, "changeExportEmbedScene", true);
    const embedded = await png(store);
    const scene = JSON.parse(await decodePngMetadata(new Blob([new Uint8Array(embedded.bytes)])));
    expect(scene.vendor).toEqual({ preserve: true });
    expect(scene.elements[0].id).toBe("a");
    expect(scene.appState.exportScale).toBeUndefined();
    await action(store, "changeExportEmbedScene", false);
    await expect(decodePngMetadata(new Blob([new Uint8Array((await png(store)).bytes)]))).rejects.toThrow("INVALID");
    const svg = await store.execute("export_file", { format: "svg" }) as { data: string };
    expect(svg.data).toContain(`width="${scaled.width}"`);
    expect(svg.data).not.toContain("payload-start");
    await action(store, "changeExportBackground", true);
    await action(store, "exportWithDarkMode", true);
    const dark = await png(store);
    const background = documentBackground({ theme: "dark", viewBackgroundColor: "#ffffff" });
    const expected = background.slice(1).match(/../g)!.map(value => Number.parseInt(value, 16));
    expect(dark.corner).toEqual([...expected, 255]);
    expect(store.ui.theme).toBe("light");
  });

  test("search uses literal original text and live frame names; statistics use transformed bounds", () => {
    const elements = convertToExcalidrawElements([
      { id: "text", type: "text", x: 0, y: 0, text: "Pricing [v2] PRICING [v2]", width: 70, autoResize: false },
      { id: "frame", type: "frame", x: 200, y: 100, width: 100, height: 100, children: [], name: "Pricing [v2]" },
      { id: "deleted", type: "text", x: 0, y: -100, text: "Pricing [v2]" },
    ], { regenerateIds: false });
    const live = elements.map(element => element.id === "deleted" ? newElementWith<ExcalidrawElement>(element, { isDeleted: true }) : element);
    const matches = searchDocument(live, "[v2]").matches;
    expect(matches.map(match => match.id)).toEqual(["frame", "text", "text"]);
    expect(matches[1]!.ranges).toEqual([[8, 12]]);
    expect(searchDocument(live, "PRICING", true).matches.map(match => match.id)).toEqual(["text"]);
    const rotated = convertToExcalidrawElements([{ id: "rotated", type: "rectangle", x: 0, y: 0, width: 100, height: 50, angle: Math.PI / 2 as Radians }], { regenerateIds: false });
    const stats = documentStats(rotated, {}, ["rotated"]);
    expect(stats.width).toBe(50);
    expect(stats.height).toBe(100);
    expect(stats.selected).toBe(1);
    expect(stats.bounds[0]).toBeCloseTo(25);
    expect(stats.bounds[1]).toBeCloseTo(-25);
  });
});
