import { expect, test } from "bun:test";
import { DEFAULT_ELEMENT_STROKE_COLOR_PALETTE } from "@excalidraw/common";
import { normalizePickerColor, sampleDocumentColor, sourceColorPalette } from "../engine/color";
import { convertToExcalidrawElements, createNativeCanvas, newElementWith, type BinaryFiles, type FileId } from "../engine/upstream";

test("picker metadata and CSS normalization use the pinned source color contract", () => {
  expect(sourceColorPalette().groups.flatMap(group => group.colors)).toEqual(Object.values(DEFAULT_ELEMENT_STROKE_COLOR_PALETTE).flat());
  expect(normalizePickerColor("rgba(255, 0, 17, .5)")).toBe("#ff001180");
  expect(normalizePickerColor(" f0a ")).toBe("#ff00aa");
  expect(normalizePickerColor("transparent")).toBe("#00000000");
  expect(normalizePickerColor("not-a-color")).toBeNull();
});

test("canvas eyedropper samples source stacking, alpha, images, frame clipping and themed background", async () => {
  const elements = convertToExcalidrawElements([
    { id: "red", type: "rectangle", x: 0, y: 0, width: 100, height: 100, backgroundColor: "#ff0000", fillStyle: "solid", strokeColor: "transparent", roughness: 0 },
    { id: "blue", type: "rectangle", x: 0, y: 0, width: 100, height: 100, backgroundColor: "#0000ff", opacity: 50, fillStyle: "solid", strokeColor: "transparent", roughness: 0 },
  ], { regenerateIds: false });
  const layered = await sampleDocumentColor(elements, {}, {}, { x: 50.9, y: 50.2 });
  expect(layered.rgba).toEqual([128, 0, 127, 255]);
  expect(layered.color).toBe("#80007f");
  expect((await sampleDocumentColor([], { viewBackgroundColor: "transparent" }, {}, { x: -100, y: 1 })).color).toBe("#00000000");
  const dark = await sampleDocumentColor([], { viewBackgroundColor: "#ffffff", theme: "dark" }, {}, { x: -100, y: 1 });
  expect(dark.displayColor).toBe("#121212");
  expect(dark.color).toBe("#ffffff");
  const transparent = await sampleDocumentColor([elements[1]!], { viewBackgroundColor: "transparent" }, {}, { x: 50, y: 50 });
  expect(transparent.rgba).toEqual([0, 0, 255, 127]);
  expect(transparent.color).toBe("#0000ff7f");

  const image = createNativeCanvas(2, 2);
  const context = image.getContext("2d");
  context.fillStyle = "#00ff00";
  context.fillRect(0, 0, 2, 2);
  const fileId = "green" as FileId;
  const files = { [fileId]: { id: fileId, created: 1, mimeType: "image/png", dataURL: image.toDataURL("image/png") } } as BinaryFiles;
  const framed = convertToExcalidrawElements([
    { id: "frame", type: "frame", x: 0, y: 0, width: 100, height: 100, children: ["image"] },
    { id: "image", type: "image", x: 80, y: 20, width: 60, height: 60, fileId, frameId: "frame", status: "saved" },
  ], { regenerateIds: false }).map(element => element.id === "frame" ? newElementWith(element, { x: 0, y: 0, width: 100, height: 100 }) : element);
  expect((await sampleDocumentColor(framed, {}, files, { x: 90, y: 50 })).color).toBe("#00ff00");
  expect((await sampleDocumentColor(framed, {}, files, { x: 120, y: 50 })).color).toBe("#ffffff");
});
