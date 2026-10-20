import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { decodeSvgBase64Payload } from "@excalidraw/excalidraw/scene/export";
import { exportDocument, parseDocument } from "../engine/files";
import { createNativeCanvas } from "../engine/upstream";

test("editable SVG export preserves frame clipping and agrees with PNG outside the frame", async () => {
  const document = parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "frame", type: "frame", x: 100, y: 100, width: 100, height: 100 },
    { id: "child", type: "rectangle", x: 50, y: 120, width: 160, height: 60, frameId: "frame", strokeColor: "transparent", backgroundColor: "#ff0000", fillStyle: "solid", roughness: 0 },
  ] });
  const appState = { exportBackground: false, exportEmbedScene: true, exportScale: 1 };
  const svg = await exportDocument({ ...document, appState, format: "svg" });
  const png = await exportDocument({ ...document, appState, format: "png" });
  const images = await Promise.all([loadImage(Buffer.from(svg.data)), loadImage(Buffer.from(png.data, "base64"))]);
  expect([images[0]!.width, images[0]!.height]).toEqual([images[1]!.width, images[1]!.height]);
  for (const image of images) {
    const context = createNativeCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    const y = Math.floor(image.height / 2);
    for (const x of [5, image.width - 5]) expect(context.getImageData(x, y, 1, 1).data[3]).toBe(0);
    expect([...context.getImageData(Math.floor(image.width / 2), y, 1, 1).data]).toEqual([255, 0, 0, 255]);
  }
  const embedded = parseDocument(JSON.parse(await decodeSvgBase64Payload({ svg: svg.data })));
  expect(embedded.elements.map(element => [element.id, element.frameId])).toEqual([["frame", null], ["child", "frame"]]);
});
