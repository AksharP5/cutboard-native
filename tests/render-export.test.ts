import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { toBrandedType } from "@excalidraw/common";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { decodePngMetadata } from "@excalidraw/excalidraw/data/image";
import { decodeSvgBase64Payload } from "@excalidraw/excalidraw/scene/export";
import { exportDocument, parseDocument, serializeDocument } from "../engine/files";
import { convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, type BinaryFiles, type FileId } from "../engine/upstream";

const drawing = () => convertToExcalidrawElements([
  { id: "export-shape", type: "rectangle", x: 10, y: 20, width: 180, height: 100, seed: 1, backgroundColor: "#ff8800", fillStyle: "solid" },
  { id: "export-text", type: "text", x: 30, y: 40, text: "Exact document", fontFamily: 2, seed: 2 },
], { regenerateIds: false }).map(element => ({ ...element, vendorElement: { nested: [1, "keep"] } }));

test("ordinary serialization is the pinned serializer output including unknown element and file fields", () => {
  const file = { id: toBrandedType<FileId>("export-file"), created: 1, mimeType: "image/png" as const,
    dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>(createNativeCanvas(2, 2).toDataURL("image/png")), vendorFile: { retained: true } };
  const elements = [...drawing(), ...convertToExcalidrawElements([
    { id: "export-image", type: "image", x: 300, y: 20, width: 20, height: 20, fileId: file.id, status: "saved" },
  ], { regenerateIds: false })];
  const appState = { ...getDefaultAppState(), width: 1000, height: 600 };
  const files: BinaryFiles = { [file.id]: file, unused: { ...file, id: toBrandedType<FileId>("unused") } };
  const canonical = serializeAsJSON(elements, appState, files, "local");
  expect(serializeDocument(elements, appState, files)).toBe(canonical);
  expect(serializeDocument(elements, appState, files, { type: "ignored", version: 99, source: "ignored", elements: [], appState: {}, files: {} })).toBe(canonical);
  const reopened = parseDocument(JSON.parse(canonical));
  expect(Reflect.get(reopened.elements[0]!, "vendorElement")).toEqual({ nested: [1, "keep"] });
  expect(Reflect.get(reopened.files[file.id]!, "vendorFile")).toEqual(file.vendorFile);
  expect(reopened.files.unused).toBeUndefined();
});

test("document and app-state extensions survive serialization while canonical fields win", () => {
  const elements = drawing();
  const state = { ...getDefaultAppState(), vendorSetting: { nested: [false, "keep"] } };
  const extras = { type: "ignored", version: 99, source: "ignored", elements: [], appState: {}, files: {}, vendorDocument: { nested: [true, "keep"] } };
  const before = structuredClone({ elements, state, extras });
  const canonical = JSON.parse(serializeAsJSON(elements, state, {}, "local"));
  const serialized = JSON.parse(serializeDocument(elements, state, {}, extras));
  expect(serialized).toEqual({ ...canonical, appState: { vendorSetting: state.vendorSetting, ...canonical.appState }, vendorDocument: extras.vendorDocument });
  expect({ elements, state, extras }).toEqual(before);
});

test("SVG and PNG export retain exact pixels with editable metadata enabled or disabled", async () => {
  const elements = drawing(), extras = { vendorDocument: { kept: true } };
  const appState = { exportBackground: false, exportScale: 1, vendorSetting: "kept" };
  for (const format of ["svg", "png"] as const) {
    const embedded = await exportDocument({ elements, files: {}, extras, appState: { ...appState, exportEmbedScene: true }, format });
    const plain = await exportDocument({ elements, files: {}, extras, appState: { ...appState, exportEmbedScene: false }, format });
    const bytes = (data: string) => format === "svg" ? Buffer.from(data) : Buffer.from(data, "base64");
    const decoded = format === "svg" ? decodeSvgBase64Payload({ svg: embedded.data }) : await decodePngMetadata(new Blob([bytes(embedded.data)]));
    const scene = parseDocument(JSON.parse(decoded));
    expect(scene.vendorDocument).toEqual(extras.vendorDocument);
    expect(Reflect.get(scene.appState, "vendorSetting")).toBe("kept");
    expect(Reflect.get(scene.elements[0]!, "vendorElement")).toEqual({ nested: [1, "keep"] });
    if (format === "svg") expect(() => decodeSvgBase64Payload({ svg: plain.data })).toThrow();
    else await expect(decodePngMetadata(new Blob([bytes(plain.data)]))).rejects.toThrow();
    const rendered = [];
    for (const data of [embedded.data, plain.data]) {
      const image = await loadImage(bytes(data));
      const context = createNativeCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      rendered.push(Buffer.from(context.getImageData(0, 0, image.width, image.height).data));
    }
    expect(rendered[0]!.equals(rendered[1]!)).toBe(true);
  }
});
