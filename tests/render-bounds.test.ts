import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderLayers } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, pointFrom, renderEnvironment, syncInvalidIndices,
  type LocalPoint, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

test("arrow layer bounds retain the rough bar pixels painted by the full source canvas", async () => {
  for (const seed of [1, 101]) {
    const elements = syncInvalidIndices(convertToExcalidrawElements([{
      id: "rough-bar", type: "arrow", x: 150, y: 150, width: 200, height: 0, points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(200, 0)],
      startArrowhead: "bar", endArrowhead: "bar", strokeWidth: 1, roughness: 2, seed,
    }], { regenerateIds: false }));
    const before = structuredClone(elements);
    const [layer] = await renderLayers(elements, {}, {});
    const map = new Map(elements.map(element => [element.id, element]));
    const source = createNativeCanvas(512, 512), target = source as unknown as HTMLCanvasElement;
    renderStaticScene({
      canvas: target, rc: rough.canvas(target), scale: 1,
      elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
      visibleElements: [...map.values()].filter(element => !element.isDeleted),
      appState: { ...getDefaultAppState(), width: 512, height: 512, offsetLeft: 0, offsetTop: 0, viewBackgroundColor: "transparent" },
      renderConfig: { canvasBackgroundColor: "#ffffff", scale: 1, renderEnvironment: renderEnvironment(),
        imageCache: new Map(), renderGrid: false, isExporting: true, embedsValidationStatus: new Map(),
        elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: "light" },
    });
    const expected = source.getContext("2d").getImageData(0, 0, 512, 512).data;
    const native = createNativeCanvas(512, 512).getContext("2d");
    native.drawImage(await loadImage(Buffer.from(layer!.svg)), layer!.x, layer!.y);
    const actual = native.getImageData(0, 0, 512, 512).data;
    let painted = 0, clipped = 0, missing = 0;
    for (let index = 3; index < expected.length; index += 4) {
      if (!expected[index]) continue;
      painted++;
      const pixel = (index - 3) / 4, x = pixel % 512, y = Math.floor(pixel / 512);
      if (x < Math.floor(layer!.x) || y < Math.floor(layer!.y)
        || x >= Math.ceil(layer!.x + layer!.width) || y >= Math.ceil(layer!.y + layer!.height)) clipped++;
      if (expected[index]! >= 128 && !actual[index]) missing++;
    }
    expect(painted).toBeGreaterThan(0);
    expect(clipped, `seed ${seed} source ink outside native layer bounds`).toBe(0);
    expect(missing, `seed ${seed} opaque source ink missing from native output`).toBe(0);
    expect(elements).toEqual(before);
  }
});
