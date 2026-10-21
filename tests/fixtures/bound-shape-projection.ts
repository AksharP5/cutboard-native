import {
  convertToExcalidrawElements, isTextElement, syncInvalidIndices,
  type NonDeletedExcalidrawElement,
} from "../../engine/upstream";
import { toBrandedType } from "@excalidraw/common";
import { sourceProjectionCase } from "./canvas-projection";

type Kind = "diamond" | "ellipse";
type Input = { name: string; kind: Kind; zoom: number; scale: number; x: number; y: number; angle: number; fontSize: number; scroll?: [number, number] };

/** Source conversion owns the shape-specific label placement and dimensions. */
export function sourceBoundShapeProjectionCases() {
  const inputs: Input[] = (["diamond", "ellipse"] as const).flatMap(kind => [
    ...[0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].map(scale => ({
      name: `bound-${kind}-zoom-${zoom}-dpr-${scale}`, kind, zoom, scale, x: 101.2, y: 103.2, angle: 0, fontSize: 23,
    }))),
    { name: `bound-${kind}-quarter-turn`, kind, zoom: 1, scale: 1.5, x: 101.2, y: 103.2, angle: Math.PI / 2, fontSize: 23 },
    { name: `bound-${kind}-gpu`, kind, zoom: 1, scale: 1.5, x: 401, y: 301, angle: 0, fontSize: 20, scroll: [0, 0] },
  ]);
  return inputs.flatMap(input => {
    const elements = syncInvalidIndices(convertToExcalidrawElements([{
      id: `${input.name}-body`, type: input.kind, x: input.x, y: input.y, width: 241, height: 121,
      angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(input.angle), roughness: 0, strokeWidth: 2,
      strokeColor: "#000000", backgroundColor: "transparent", customData: { projection: { retained: true, kind: input.kind } },
      label: { text: "HHHHHHHH", strokeColor: "#000000", fontFamily: 5, fontSize: input.fontSize },
    }], { regenerateIds: false })).map(element => ({ ...element, vendorProjection: { retained: true, kind: input.kind } }));
    const original = JSON.stringify(elements), bodyId = elements.find(element => !isTextElement(element))!.id, labelId = elements.find(isTextElement)!.id;
    const cases = elements.map(element => ({ ...sourceProjectionCase({ ...input, name: `${input.name}-${isTextElement(element) ? "label" : "body"}` }, element, input.scroll, elements), kind: input.kind, bodyId, labelId }));
    if (JSON.stringify(elements) !== original) throw new Error("Source projection mutated the canonical bound-shape graph");
    return cases;
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(sourceBoundShapeProjectionCases()));
  process.exit(0);
}
