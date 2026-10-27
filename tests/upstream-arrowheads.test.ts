import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { renderLayers } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, pointFrom, syncInvalidIndices,
  type LocalPoint,
} from "../engine/upstream";

test("short-segment triangle heads paint their full source fill in native layers in both themes", async () => {
  const elements = syncInvalidIndices(convertToExcalidrawElements([{
    id: "short-head", type: "arrow", x: 40, y: 40,
    points: [[0, 0], [24, 10], [24, 17]].map(([x, y]) => pointFrom<LocalPoint>(x, y)),
    endArrowhead: "triangle", roundness: null, roughness: 0, strokeWidth: 2, seed: 1,
    customData: { retained: "short-head" },
  }], { regenerateIds: false }));
  const before = structuredClone(elements);
  for (const theme of ["light", "dark"] as const) {
    const layers = await renderLayers(elements, { ...getDefaultAppState(), theme }, {});
    expect(layers.map(layer => layer.id)).toEqual(["short-head"]);
    const layer = layers[0]!;
    const canvas = createNativeCanvas(160, 100);
    const context = canvas.getContext("2d");
    context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x, layer.y, layer.width, layer.height);
    // Beside the shaft, inside the triangle extending past the final 7 px segment.
    expect(context.getImageData(66, 51, 1, 1).data[3]).toBe(255);
    expect(elements).toEqual(before);
  }
});
