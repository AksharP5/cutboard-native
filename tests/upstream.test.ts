import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { getFontString, toBrandedType } from "@excalidraw/common";
import {
  convertToExcalidrawElements, createNativeCanvas, newElementWith, newTextElement,
  computeBoundTextPosition, getTextElementAngle, getCommonBounds, getContainerElement, isBoundToContainer, isTextElement, pointFrom,
  renderEnvironment, type BinaryFiles, type FileId, type ExcalidrawElementSkeleton,
  type LocalPoint, type Radians,
} from "../engine/upstream.ts";
import { renderLayers, renderEditingLayer, renderEditingTextLayer, type RenderLayer } from "../engine/render.ts";
import { exportDocument, importDocument, importLibrary, parseDocument, serializeDocument, serializeLibrary } from "../engine/files.ts";

const directory = await mkdtemp(join(tmpdir(), "cutboard-native-upstream-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

function shapes(skeletons: ExcalidrawElementSkeleton[]) {
  return convertToExcalidrawElements(skeletons, { regenerateIds: false });
}
async function pixel(layer: RenderLayer, x: number, y: number) {
  const image = await loadImage(Buffer.from(layer.svg));
  const context = createNativeCanvas(layer.width, layer.height).getContext("2d");
  if (layer.fixedHole) {
    const [x, y, width, height] = layer.fixedHole;
    context.beginPath(); context.rect(0, 0, layer.width, layer.height);
    context.rect(x - layer.x, y - layer.y, width, height); context.clip("evenodd");
  }
  context.drawImage(image, 0, 0);
  return [...context.getImageData(Math.round(x - layer.x), Math.round(y - layer.y), 1, 1).data];
}
async function inkPoint(layer: RenderLayer) {
  const image = await loadImage(Buffer.from(layer.svg));
  const context = createNativeCanvas(layer.width, layer.height).getContext("2d");
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, layer.width, layer.height).data;
  const ink = pixels.findIndex((value, index) => index % 4 === 3 && value > 200);
  return ink < 0 ? null : { x: layer.x + Math.floor(ink / 4) % layer.width, y: layer.y + Math.floor(ink / 4 / layer.width) };
}

describe("upstream engine adapter", () => {
  test("uses actual upstream fonts for measured layout and native vector text", async () => {
    const wide = newTextElement({ x: 0, y: 0, text: "WWWW" });
    const narrow = newTextElement({ x: 0, y: 0, text: "iiii" });
    expect(wide.width).toBeGreaterThan(narrow.width * 2);
    const metrics = renderEnvironment().textMetrics!;
    expect(wide.width).toBeCloseTo(metrics.getLineWidth(wide.text, getFontString(wide)), 4);
    const elements = shapes([{ id: "box", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Hello мир" } }]);
    const before = structuredClone(elements), label = elements.find(isTextElement)!;
    const layers = await renderLayers(elements, {}, {});
    expect(layers.map(layer => layer.id)).toEqual(["box", label.id]);
    for (const layer of layers) {
      expect(layer.svg).toContain("<path");
      expect(layer.svg).not.toContain("<text");
    }
    expect(await inkPoint(layers.find(layer => layer.id === label.id)!)).not.toBeNull();
    const again = await renderLayers(elements, {}, {});
    for (const [index, layer] of again.entries()) expect(layer).toBe(layers[index]);
    expect(elements).toEqual(before);
  });

  test("uses upstream bindings and invalidates a native layer when its label changes", async () => {
    const elements = shapes([
      { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80 },
      { id: "right", type: "ellipse", x: 300, y: 0, width: 120, height: 80 },
      { id: "edge", type: "arrow", x: 120, y: 40, start: { id: "left" }, end: { id: "right" }, label: { text: "before" }, endArrowhead: "triangle" },
    ]);
    const before = await renderLayers(elements, {}, {});
    const label = elements.find((element) => element.type === "text")!;
    expect(before.map(layer => layer.id)).toEqual(["left", "right", "edge", label.id]);
    const changed = elements.map((element) => element.id === label.id ? newElementWith(element, { text: "after" } as Partial<typeof element>) : element);
    const after = await renderLayers(changed, {}, {});
    expect(after.find((layer) => layer.id === "edge")!.version).not.toBe(before.find((layer) => layer.id === "edge")!.version);
    expect(after.find(layer => layer.id === label.id)!.version).not.toBe(before.find(layer => layer.id === label.id)!.version);
    const edge = elements.find((element) => element.id === "edge");
    expect(edge?.type === "arrow" && edge.startBinding?.elementId).toBe("left");
    expect(edge?.type === "arrow" && edge.endBinding?.elementId).toBe("right");
  });

  test("keeps canonical bound labels visible while the editing owner receives one label-free layer", async () => {
    const elements = shapes([{ id: "box", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Shared draft" } }]);
    const before = structuredClone(elements), text = elements.find(isTextElement)!;
    const canonical = await renderLayers(elements, {}, {});
    expect(canonical.map(layer => layer.id)).toEqual(["box", text.id]);
    const body = canonical.find(layer => layer.id === "box")!, glyphs = canonical.find(layer => layer.id === text.id)!;
    const editing = await renderEditingLayer(elements, {}, {}, text.id);
    expect(editing?.id).toBe("box");
    expect(editing!.svg).toBe(body.svg);
    expect(editing!.version).not.toBe(body.version);
    const ink = await inkPoint(glyphs);
    expect(ink).not.toBeNull();
    expect((await pixel(body, ink!.x, ink!.y))[3]).toBe(0);
    expect((await pixel(editing!, ink!.x, ink!.y))[3]).toBe(0);
    const again = await renderLayers(elements, {}, {});
    for (const [index, layer] of again.entries()) expect(layer).toBe(canonical[index]);
    expect(await renderEditingLayer(elements, {}, {}, text.id)).toBe(editing);
    expect(elements).toEqual(before);
    const unbound = shapes([{ id: "free", type: "text", x: 0, y: 0, text: "Free draft" }]);
    expect(await renderEditingLayer(unbound, {}, {}, "free")).toBeNull();
    expect(await renderLayers(unbound, {}, {})).toHaveLength(1);
  });

  test("editing arrow labels retain the upstream gap while hiding only their glyphs", async () => {
    const elements = shapes([{ id: "arrow", type: "arrow", x: 0, y: 40, width: 300, height: 0, points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(300, 0)], roughness: 0, strokeWidth: 2, label: { text: "MMMM", fontFamily: 2, fontSize: 30 } }]);
    const before = structuredClone(elements), text = elements.find(isTextElement)!;
    const layers = await renderLayers(elements, {}, {});
    expect(layers.map(layer => layer.id)).toEqual(["arrow", text.id]);
    const canonical = layers.find(layer => layer.id === "arrow")!, glyphs = layers.find(layer => layer.id === text.id)!;
    const editing = (await renderEditingLayer(elements, {}, {}, text.id))!;
    expect(editing.fixedHole).toEqual(canonical.fixedHole);
    expect(editing.svg).toBe(canonical.svg);
    expect(editing.version).not.toBe(canonical.version);
    const unbound = (await renderLayers(elements.filter(element => element.id !== text.id), {}, {}))[0]!;
    const x = text.x - 2;
    const y = text.y + text.height / 2;
    expect((await pixel(canonical, x, y))[3]).toBe(0);
    expect((await pixel(editing, x, y))[3]).toBe(0);
    expect((await pixel(unbound, x, y))[3]).toBeGreaterThan(0);
    const ink = await inkPoint(glyphs);
    expect(ink).not.toBeNull();
    expect((await pixel(glyphs, ink!.x, ink!.y))[3]).toBeGreaterThan(200);
    expect((await pixel(canonical, ink!.x, ink!.y))[3]).toBe(0);
    expect((await pixel(editing, ink!.x, ink!.y))[3]).toBe(0);
    expect(await renderEditingLayer(elements, {}, {}, text.id)).toBe(editing);
    expect(elements).toEqual(before);
  });

  test("editing glyphs use source bound positions and angles without frame clipping or scene occlusion", async () => {
    const elements = shapes([
      { id: "frame", type: "frame", x: 0, y: 0, width: 20, height: 20, children: [], opacity: 10 },
      { id: "box", type: "rectangle", x: 100, y: 100, width: 180, height: 100, angle: toBrandedType<Radians>(Math.PI / 4), frameId: "frame", groupIds: ["group"], label: { text: "Source glyphs", fontFamily: 2, fontSize: 30 } },
      { id: "cover", type: "rectangle", x: 0, y: 0, width: 500, height: 500, roughness: 0, fillStyle: "solid", backgroundColor: "#0000ff" },
    ]);
    const map = new Map(elements.map(element => [element.id, element]));
    const text = elements.find(isTextElement)!;
    if (!isBoundToContainer(text)) throw new Error("Fixture must create bound text");
    const box = getContainerElement(text, map)!;
    const position = computeBoundTextPosition(box, text, map);
    const detached = { ...text, ...position, angle: toBrandedType<typeof text.angle>(getTextElementAngle(text, box)), frameId: null, containerId: null, groupIds: [] };
    const reference = (await renderLayers([detached], {}, {}))[0]!;
    const canonical = await renderLayers(elements, {}, {});
    const container = await renderEditingLayer(elements, {}, {}, text.id);
    const overlay = (await renderEditingTextLayer(elements, {}, {}, text.id))!;
    const bounds = getCommonBounds([detached]);
    expect(overlay.x).toBe(Math.floor(bounds[0] - 16));
    expect(overlay.y).toBe(Math.floor(bounds[1] - 16));
    expect(overlay.svg).toBe(reference.svg);
    expect(overlay.svg).toContain("<path");
    const image = await loadImage(Buffer.from(overlay.svg));
    const context = createNativeCanvas(overlay.width, overlay.height).getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, overlay.width, overlay.height).data;
    const ink = pixels.findIndex((value, index) => index % 4 === 3 && value > 200);
    expect(ink).toBeGreaterThan(-1);
    const x = overlay.x + Math.floor(ink / 4) % overlay.width;
    const y = overlay.y + Math.floor(ink / 4 / overlay.width);
    expect((await pixel(canonical.find(layer => layer.id === "box")!, x, y))[3]).toBe(0);
    expect(await pixel(canonical.find(layer => layer.id === "cover")!, x, y)).toEqual([0, 0, 255, 255]);
    expect((await pixel(overlay, x, y))[3]).toBeGreaterThan(200);
    expect(await renderEditingTextLayer(elements, {}, {}, text.id)).toBe(overlay);
    expect(await renderEditingLayer(elements, {}, {}, text.id)).toBe(container);
    expect((await renderLayers(elements, {}, {}))[0]).toBe(canonical[0]);
    expect(await renderEditingTextLayer(elements, {}, {}, "missing")).toBeNull();
    expect(await renderEditingTextLayer(elements.map(element => element.id === text.id ? { ...element, isDeleted: true } : element), {}, {}, text.id)).toBeNull();
  });

  test("clips native vector content to its upstream frame", async () => {
    const elements = shapes([
      { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100, children: ["child"], name: "Frame" },
      { id: "child", type: "rectangle", x: 80, y: 20, width: 60, height: 60, frameId: "frame", roughness: 0, strokeColor: "transparent", fillStyle: "solid", backgroundColor: "#ff0000" },
    ]);
    const positioned = elements.map((element) => element.id === "frame" ? newElementWith(element, { x: 0, y: 0, width: 100, height: 100 }) : element);
    const layers = await renderLayers(positioned, {}, {});
    const child = layers.find((layer) => layer.id === "child")!;
    expect(await pixel(child, 90, 50)).toEqual([255, 0, 0, 255]);
    expect((await pixel(child, 120, 50))[3]).toBe(0);
  });

  test("preserves extension data and refuses unsupported or duplicate elements", () => {
    const elements = shapes([{ id: "r", type: "rectangle", x: 10, y: 20, width: 100, height: 80 }]);
    const document = parseDocument({ type: "excalidraw", vendor: { revision: 3 }, appState: { vendorSetting: true, width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 }, elements: elements.map((element) => ({ ...element, vendorProperty: "keep" })) });
    const json = JSON.parse(serializeDocument(document.elements, document.appState, document.files, { vendor: document.vendor }));
    expect(json.vendor).toEqual({ revision: 3 });
    expect(json.appState.vendorSetting).toBe(true);
    expect([json.appState.width, json.appState.height, json.appState.offsetLeft, json.appState.offsetTop]).toEqual([undefined, undefined, undefined, undefined]);
    expect(json.elements[0].vendorProperty).toBe("keep");
    expect(() => parseDocument({ type: "excalidraw", elements: [{ ...elements[0], type: "future-shape" }] })).toThrow();
    expect(() => parseDocument({ type: "excalidraw", elements: [elements[0], elements[0]] })).toThrow("Duplicate element id");
    expect(() => parseDocument({ type: "excalidraw", elements, version: 99 })).toThrow();
  });

  test("round trips JSON, vector SVG and PNG with images and editable scene metadata", async () => {
    const image = createNativeCanvas(16, 16);
    image.getContext("2d").fillStyle = "#00ff00";
    image.getContext("2d").fillRect(0, 0, 16, 16);
    const fileId = "image-file";
    const files = { [fileId]: { id: fileId, created: 1, mimeType: "image/png", dataURL: image.toDataURL("image/png") } } as unknown as BinaryFiles;
    const elements = shapes([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Editable scene" } },
      { id: "image", type: "image", x: 220, y: 0, width: 64, height: 64, fileId: fileId as FileId, status: "saved" },
    ]);
    const layers = await renderLayers(elements, {}, files);
    const nativeImage = layers.find((layer) => layer.id === "image")!;
    expect(nativeImage.svg).toContain("data:image/png;base64,");
    for (const format of ["excalidraw", "svg", "png"] as const) {
      const path = join(directory, `roundtrip.${format}`);
      const exported = await exportDocument({ format, path, elements, appState: { exportEmbedScene: true }, files, extras: { vendor: "kept" } });
      const imported = await importDocument(path);
      expect(imported.elements.map((element) => element.id).sort()).toEqual(elements.map((element) => element.id).sort());
      expect(imported.files[fileId]!.dataURL).toBe(files[fileId]!.dataURL);
      expect(imported.vendor).toBe("kept");
      if (format === "svg") {
        expect(exported.data).toContain("payload-type:application/vnd.excalidraw+json");
        expect(exported.data).not.toContain("<text");
      }
      if (format === "png") {
        const png = Buffer.from(exported.data, "base64");
        expect(png.subarray(1, 4).toString()).toBe("PNG");
        const decoded = await loadImage(png);
        const context = createNativeCanvas(decoded.width, decoded.height).getContext("2d");
        context.drawImage(decoded, 0, 0);
        expect([...context.getImageData(260, 40, 1, 1).data]).toEqual([0, 255, 0, 255]);
      }
    }
  });

  test("imports old libraries through upstream migration", async () => {
    const elements = shapes([{ id: "library-box", type: "rectangle", x: 0, y: 0, width: 80, height: 50 }]);
    const path = join(directory, "legacy.excalidrawlib");
    await Bun.write(path, JSON.stringify({ type: "excalidrawlib", version: 1, library: [elements] }));
    const items = await importLibrary(path);
    expect(items).toHaveLength(1);
    expect(items[0]!.elements[0]!.id).toBe("library-box");
    const serialized = JSON.parse(serializeLibrary(items));
    expect(serialized.version).toBe(2);
    expect(serialized.libraryItems[0].elements[0].type).toBe("rectangle");
  });
});
