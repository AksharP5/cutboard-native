import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { getFontString } from "@excalidraw/common";
import {
  convertToExcalidrawElements, createNativeCanvas, newElementWith, newTextElement,
  renderEnvironment, type BinaryFiles, type FileId, type ExcalidrawElementSkeleton,
} from "../engine/upstream.ts";
import { renderLayers, renderEditingLayer, type RenderLayer } from "../engine/render.ts";
import { exportDocument, importDocument, importLibrary, parseDocument, serializeDocument, serializeLibrary } from "../engine/files.ts";

const directory = await mkdtemp(join(tmpdir(), "cutboard-native-upstream-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

function shapes(skeletons: ExcalidrawElementSkeleton[]) {
  return convertToExcalidrawElements(skeletons, { regenerateIds: false });
}
async function pixel(layer: RenderLayer, x: number, y: number) {
  const image = await loadImage(Buffer.from(layer.svg));
  const context = createNativeCanvas(layer.width, layer.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return [...context.getImageData(Math.round(x - layer.x), Math.round(y - layer.y), 1, 1).data];
}

describe("upstream engine adapter", () => {
  test("uses actual upstream fonts for measured layout and native vector text", async () => {
    const wide = newTextElement({ x: 0, y: 0, text: "WWWW" });
    const narrow = newTextElement({ x: 0, y: 0, text: "iiii" });
    expect(wide.width).toBeGreaterThan(narrow.width * 2);
    const metrics = renderEnvironment().textMetrics!;
    expect(wide.width).toBeCloseTo(metrics.getLineWidth(wide.text, getFontString(wide)), 4);
    const elements = shapes([{ id: "box", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Hello мир" } }]);
    const layers = await renderLayers(elements, {}, {});
    expect(layers).toHaveLength(1);
    expect(layers[0]!.svg).toContain("<path");
    expect(layers[0]!.svg).not.toContain("<text");
    const again = await renderLayers(elements, {}, {});
    expect(again[0]).toBe(layers[0]);
  });

  test("uses upstream bindings and invalidates a native layer when its label changes", async () => {
    const elements = shapes([
      { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80 },
      { id: "right", type: "ellipse", x: 300, y: 0, width: 120, height: 80 },
      { id: "edge", type: "arrow", x: 120, y: 40, start: { id: "left" }, end: { id: "right" }, label: { text: "before" }, endArrowhead: "triangle" },
    ]);
    const before = await renderLayers(elements, {}, {});
    expect(before).toHaveLength(3);
    const label = elements.find((element) => element.type === "text")!;
    const changed = elements.map((element) => element.id === label.id ? newElementWith(element, { text: "after" } as Partial<typeof element>) : element);
    const after = await renderLayers(changed, {}, {});
    expect(after.find((layer) => layer.id === "edge")!.version).not.toBe(before.find((layer) => layer.id === "edge")!.version);
    const edge = elements.find((element) => element.id === "edge");
    expect(edge?.type === "arrow" && edge.startBinding?.elementId).toBe("left");
    expect(edge?.type === "arrow" && edge.endBinding?.elementId).toBe("right");
  });

  test("keeps canonical bound labels visible while the editing owner receives one label-free layer", async () => {
    const elements = shapes([{ id: "box", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Shared draft" } }]);
    const text = elements.find(element => element.type === "text")!;
    const canonical = await renderLayers(elements, {}, {});
    const editing = await renderEditingLayer(elements, {}, {}, text.id);
    expect(editing?.id).toBe("box");
    expect(editing!.svg).not.toBe(canonical[0]!.svg);
    expect(editing!.version).not.toBe(canonical[0]!.version);
    expect((await renderLayers(elements, {}, {}))[0]).toBe(canonical[0]);
    expect(await renderEditingLayer(elements, {}, {}, text.id)).toBe(editing);
    const unbound = shapes([{ id: "free", type: "text", x: 0, y: 0, text: "Free draft" }]);
    expect(await renderEditingLayer(unbound, {}, {}, "free")).toBeNull();
    expect(await renderLayers(unbound, {}, {})).toHaveLength(1);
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
