import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { renderLayers } from "../engine/render";
import { createNativeCanvas, getCommonBounds, renderEnvironment, type ExcalidrawElement } from "../engine/upstream";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><path fill="#ff0000" d="M0 0h20v20H0z"/><path fill="#0000ff" d="M20 0h20v20H20z"/></svg>';
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
const seedsByContent = (elements: readonly ExcalidrawElement[]) => Object.fromEntries(elements.map(element => [element.type === "text" ? `text:${element.originalText}` : element.type, element.seed]));

function png() {
  const canvas = createNativeCanvas(4, 2), context = canvas.getContext("2d");
  context.fillStyle = "#00ff00"; context.fillRect(0, 0, 4, 2);
  return canvas.toBuffer("image/png").toString("base64");
}

async function groupedClipboard() {
  const source = new DocumentStore();
  await source.execute("create_elements", { elements: [
    { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80, seed: 123, customData: { preserved: ["extension", 1] }, label: { text: "Left" } },
    { id: "right", type: "ellipse", x: 300, y: 0, width: 120, height: 80, seed: 456 },
  ] });
  await source.execute("connect", { fromId: "left", toId: "right", label: "request" });
  await source.execute("paste_image", { data: png(), mimeType: "image/png", x: 150, y: 150, width: 80 });
  await source.execute("select", { ids: live(source).filter(element => !(element.type === "text" && element.containerId)).map(element => element.id) });
  await source.execute("group");
  const copied = await source.execute("copy") as { text: string };
  return { source, text: copied.text };
}

test("structured paste remaps grouped images and bindings, with plain paste retaining source seeds", async () => {
  const { source, text } = await groupedClipboard(), originals = live(source);
  expect(originals).toHaveLength(6);
  const sourceIds = new Set(originals.map(element => element.id)), sourceGroups = new Set(originals.flatMap(element => element.groupIds));
  for (const plain of [false, true]) {
    const store = new DocumentStore();
    const result = await store.execute("paste", { text, x: 600, y: 400, plain }) as { ids: string[] };
    const pasted = live(store), map = new Map(pasted.map(element => [element.id, element]));
    expect(pasted).toHaveLength(originals.length); expect(pasted.every(element => !sourceIds.has(element.id))).toBe(true);
    const groups = new Set(pasted.flatMap(element => element.groupIds));
    expect(groups.size).toBe(1); expect([...groups].every(id => !sourceGroups.has(id))).toBe(true);
    expect(pasted.every(element => element.groupIds.length === 1)).toBe(true);
    if (plain) expect(seedsByContent(pasted)).toEqual(seedsByContent(originals));
    else expect(seedsByContent(pasted)).not.toEqual(seedsByContent(originals));
    expect(pasted.find(element => element.type === "rectangle")!.customData).toEqual({ preserved: ["extension", 1] });
    const arrow = pasted.find(element => element.type === "arrow");
    if (arrow?.type !== "arrow") throw new Error("Missing pasted arrow");
    expect(map.get(arrow.startBinding!.elementId)?.type).toBe("rectangle"); expect(map.get(arrow.endBinding!.elementId)?.type).toBe("ellipse");
    for (const label of pasted.filter(element => element.type === "text")) {
      if (label.type !== "text" || !label.containerId) throw new Error("Expected bound label");
      expect(map.get(label.containerId)?.boundElements).toContainEqual({ id: label.id, type: "text" });
      expect(result.ids).not.toContain(label.id);
    }
    const image = pasted.find(element => element.type === "image");
    if (image?.type !== "image" || !image.fileId) throw new Error("Missing pasted image");
    expect(store.document.files[image.fileId]).toEqual(source.document.files[image.fileId]);
    expect(store.ui.selectedIds).toEqual(result.ids);
    const bounds = getCommonBounds(pasted);
    expect((bounds[0] + bounds[2]) / 2).toBeCloseTo(600, 6); expect((bounds[1] + bounds[3]) / 2).toBeCloseTo(400, 6);
    await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.document.files).toEqual({}); expect(store.dirty).toBe(false);
    await store.execute("redo"); expect(live(store)).toHaveLength(originals.length); expect(store.document.files[image.fileId]).toEqual(source.document.files[image.fileId]);
  }
});

test("SVG text paste embeds vector bytes and visible pixels as one undoable edit", async () => {
  const store = new DocumentStore();
  await store.execute("paste", { text: svg, x: 300, y: 200 });
  const image = live(store)[0]!;
  if (image.type !== "image" || !image.fileId) throw new Error("SVG paste did not create an image");
  expect(live(store)).toHaveLength(1); expect([image.x, image.y, image.width, image.height]).toEqual([280, 190, 40, 20]);
  const file = store.document.files[image.fileId]!;
  expect(file.mimeType).toBe("image/svg+xml"); expect(file.dataURL).toStartWith("data:image/svg+xml;base64,");
  const markup = Buffer.from(file.dataURL.split(",")[1]!, "base64").toString();
  expect(markup).toContain("<path");
  for (const dataURL of [file.dataURL, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`]) {
    const restored = new DocumentStore(parseDocument({ ...store.document, files: { [image.fileId]: { ...file, dataURL } } }));
    const layer = (await renderLayers(restored.document.elements, restored.document.appState, restored.document.files))[0]!;
    expect(layer.svg).toContain("<image"); expect(layer.svg).toContain("data:image/png;base64,");
    const exported = await restored.execute("export_file", { format: "png" }) as { data: string };
    const rendered = await loadImage(Buffer.from(exported.data, "base64")), context = createNativeCanvas(rendered.width, rendered.height).getContext("2d");
    context.drawImage(rendered, 0, 0);
    expect([...context.getImageData(rendered.width / 2 - 10, rendered.height / 2, 1, 1).data]).toEqual([255, 0, 0, 255]);
    expect([...context.getImageData(rendered.width / 2 + 10, rendered.height / 2, 1, 1).data]).toEqual([0, 0, 255, 255]);
    expect(dataURL).toBe(restored.document.files[image.fileId]!.dataURL);
  }
  await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.document.files).toEqual({});
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  await store.execute("redo"); expect(live(store)).toHaveLength(1); expect(store.document.files[image.fileId]).toEqual(file);
});

test("native image loading retains data URL getters, load/error callbacks and intrinsic dimensions", async () => {
  for (const [source, width, height] of [
    [`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, 40, 20],
    [`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, 40, 20],
    [`data:image/png;base64,${png()}`, 4, 2],
  ] as const) {
    const image = renderEnvironment().createImage();
    expect(image.src).toBe(""); expect(image.naturalWidth).toBe(0);
    let loads = 0;
    await new Promise<void>((resolve, reject) => {
      image.onload = () => { loads++; resolve(); }; image.onerror = reject; image.src = source;
      expect(image.src).toBe(source);
    });
    expect(loads).toBe(1); expect([image.width, image.height, image.naturalWidth, image.naturalHeight, image.complete]).toEqual([width, height, width, height, true]);
    const invalid = `data:image/svg+xml,${encodeURIComponent("not an image")}`;
    const error = await new Promise<unknown>((resolve, reject) => {
      image.onload = () => reject(new Error("Invalid SVG unexpectedly loaded")); image.onerror = resolve; image.src = invalid;
    });
    expect(error).toBeInstanceOf(Error); expect(image.src).toBe(invalid); expect([image.naturalWidth, image.naturalHeight, image.complete]).toEqual([0, 0, true]);
  }
});

test("a failed batch after image and text paste restores exact scene, UI, revision, files and redo", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "existing", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] });
  await store.execute("paste_image", { data: png(), mimeType: "image/png", x: 300, y: 100 });
  await store.execute("update_elements", { updates: [{ id: "existing", fields: { x: 40 } }] });
  await store.execute("undo");
  await store.execute("set_tool", { tool: "diamond" });
  const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
  expect((await store.snapshot()).canRedo).toBe(true);
  await expect(store.execute("batch", { commands: [
    { method: "create_elements", params: { elements: [{ id: "temporary", type: "ellipse", x: 0, y: 0, width: 50, height: 40 }] } },
    { method: "paste", params: { text: svg, x: 100, y: 100 } },
    { method: "paste", params: { text: "Ordinary pasted text", x: 200, y: 200 } },
    { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 20 } }] } },
  ] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
  expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("redo"); expect(live(store).find(element => element.id === "existing")!.x).toBe(40);
  expect(live(store)).toHaveLength(2); expect(Object.keys(store.document.files)).toEqual(Object.keys(before.document.files));
});

test("ordinary mixed JSON stays literal text instead of becoming partial elements", async () => {
  const text = JSON.stringify({ elements: [{ type: "rectangle", x: 20, y: 30, width: 100, height: 80 }, { application: "ordinary JSON" }], message: "Keep this whole object" });
  for (const plain of [false, true]) {
    const store = new DocumentStore();
    await store.execute("paste", { text, plain, x: 300, y: 200 });
    expect(live(store)).toHaveLength(1);
    const element = live(store)[0]!;
    if (element.type !== "text") throw new Error("Ordinary JSON became a shape");
    expect(element.originalText).toBe(text); expect(store.document.files).toEqual({});
    await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.dirty).toBe(false);
  }
});

test("provider links paste from the grid-snapped cursor using source sizes and transparent styling", async () => {
  const store = new DocumentStore();
  await store.execute("set_style", { style: { strokeColor: "#ff0000", backgroundColor: "#0000ff", opacity: 60, roughness: 2 } });
  await store.execute("set_viewport", { gridSize: 20 });
  const result = await store.execute("paste", { text: "https://vimeo.com/76979871\nhttps://www.instagram.com/p/BsOGulcndj-/", x: 113, y: 87 }) as { ids: string[] };
  const elements = live(store);
  expect(elements).toHaveLength(2);
  expect(elements[0]).toMatchObject({ type: "embeddable", x: 120, y: 80, width: 560, height: 315, strokeColor: "transparent", backgroundColor: "transparent", opacity: 60, roughness: 2 });
  expect(elements[1]).toMatchObject({ type: "embeddable", x: 700, y: 80, width: 400, height: 720 });
  expect(store.ui.selectedIds).toEqual(result.ids);
  await store.execute("undo"); expect(live(store)).toEqual([]);
});

test("a failed cut batch preserves the previously copied elements for subsequent keyboard paste", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "first", type: "rectangle", x: 0, y: 0, width: 100, height: 80, customData: { clipboard: "original" } },
    { id: "second", type: "ellipse", x: 200, y: 0, width: 100, height: 80, customData: { clipboard: "failed-cut" } },
  ] });
  await store.execute("copy", { ids: ["first"] }); await store.execute("select", { ids: ["second"] });
  const before = structuredClone(store.document);
  await expect(store.execute("batch", { commands: [
    { method: "cut" },
    { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 20 } }] } },
  ] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(store.document).toEqual(before);
  await store.execute("ui.key", { key: "v", ctrl: true });
  const pasted = live(store).filter(element => !["first", "second"].includes(element.id));
  expect(pasted).toHaveLength(1); expect(pasted[0]!.customData).toEqual({ clipboard: "original" });
});
