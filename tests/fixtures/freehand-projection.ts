import { getSizeFromPoints, toBrandedType } from "@excalidraw/common";
import { newFreeDrawElement, pointFrom, syncInvalidIndices, type LocalPoint, type Radians } from "../../engine/upstream";
import { sourceProjectionCase } from "./canvas-projection";

const pressureModes = ["simulated", "explicit"] as const;
const angles = [0, Math.PI / 2] as const;
const stroke = [[0, 0], [27, 12], [61, 47], [101, 61]].map(([x, y]) => pointFrom<LocalPoint>(x!, y!));
const negative = [[0, 0], [-27, -12], [61, 47], [101, 61]].map(([x, y]) => pointFrom<LocalPoint>(x!, y!));
type Input = {
  name: string; pressureMode: typeof pressureModes[number]; kind: "stroke" | "negative" | "dot" | "gpu";
  strokeWidth: number; zoom: number; scale: number; angle: number; x: number; y: number;
  points: readonly LocalPoint[]; scroll?: [number, number];
};

/** Every expected offset comes from actual cached source renders, not stroke geometry copied into the fixture. */
export function sourceFreehandProjectionCases() {
  const inputs: Input[] = pressureModes.flatMap(pressureMode => [1, 2, 4].flatMap(strokeWidth =>
    [0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].flatMap(scale => angles.map(angle => ({
      name: `freehand-${pressureMode}-width-${strokeWidth}-zoom-${zoom}-dpr-${scale}-angle-${angle}`,
      pressureMode, kind: "stroke", strokeWidth, zoom, scale, angle, x: 101, y: 103, points: stroke,
    }))))));
  for (const pressureMode of pressureModes) for (const angle of angles) {
    for (const kind of ["negative", "dot"] as const) inputs.push({
      name: `freehand-${pressureMode}-${kind}-angle-${angle}`, pressureMode, kind,
      strokeWidth: 2, zoom: 1, scale: 1.5, angle, x: 101, y: 103,
      points: kind === "negative" ? negative : [pointFrom<LocalPoint>(0, 0)],
    });
  }
  inputs.push({ name: "freehand-gpu-half-tie", pressureMode: "simulated", kind: "gpu", strokeWidth: 2,
    zoom: 1, scale: 1.5, angle: 0, x: 401, y: 301, points: stroke, scroll: [0, 0] });
  return inputs.map(input => {
    const points = input.points.map(([x, y]) => pointFrom<LocalPoint>(x, y));
    const simulatePressure = input.pressureMode === "simulated";
    const elements = syncInvalidIndices([{ ...newFreeDrawElement({
      type: "freedraw", x: input.x, y: input.y, ...getSizeFromPoints(points),
      angle: toBrandedType<Radians>(input.angle), strokeWidth: input.strokeWidth, strokeColor: "#000000",
      simulatePressure, pressures: simulatePressure ? [] : [0.15, 0.85, 0.3, 0.95].slice(0, points.length), points,
      customData: { projection: { retained: true, pressureMode: input.pressureMode } },
    }), id: input.name, vendorProjection: { retained: true, kind: input.kind } }]);
    const element = elements[0]!, original = JSON.stringify(elements);
    const result = { ...sourceProjectionCase(input, element, input.scroll, elements), element, kind: input.kind, pressureMode: input.pressureMode };
    if (JSON.stringify(elements) !== original) throw new Error("Source projection mutated the canonical freehand graph");
    return result;
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(sourceFreehandProjectionCases()));
  process.exit(0);
}
