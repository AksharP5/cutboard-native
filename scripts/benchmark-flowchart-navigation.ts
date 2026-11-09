import { FlowChartNavigator } from "@excalidraw/element/flowchart";
import { newArrowElement, newElement } from "@excalidraw/element/newElement";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import { pointFrom } from "@excalidraw/math";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 2 || count > 10_000)) throw new Error("Node counts must be integers between 2 and 10000");
const warmup = 20, samples = 60;
for (const count of counts.length ? counts : [16, 1000]) {
  const elements = new Map<string, ExcalidrawElement>();
  for (let index = 0; index < count; index++) {
    const node = { ...newElement({ type: "rectangle", x: index * 30, y: 0, width: 20, height: 10 }), id: `node-${index}` };
    elements.set(node.id, node);
    if (!index) continue;
    const arrow: ExcalidrawElement = { ...newArrowElement({ type: "arrow", x: (index - 1) * 30 + 20, y: 5,
      width: 10, height: 0, points: [pointFrom(0, 0), pointFrom(10, 0)], elbowed: true }),
      id: `arrow-${index}`,
      startBinding: { elementId: `node-${index - 1}`, fixedPoint: [1, .5], mode: "orbit" },
      endBinding: { elementId: node.id, fixedPoint: [0, .5], mode: "orbit" } };
    elements.set(arrow.id, arrow);
    for (const id of [`node-${index - 1}`, node.id]) {
      const bound = elements.get(id)!;
      elements.set(id, { ...bound, boundElements: [...(bound.boundElements ?? []), { id: arrow.id, type: "arrow" }] });
    }
  }
  const navigator = new FlowChartNavigator(), startNode = elements.get("node-0")!;
  const elapsed: number[] = [];
  for (let index = 0; index < warmup + samples; index++) {
    navigator.clear();
    const start = performance.now();
    const selected = navigator.exploreByDirection(startNode, elements, "right");
    if (index >= warmup) elapsed.push(performance.now() - start);
    if (selected !== "node-1") throw new Error(`Unexpected navigation target: ${selected}`);
  }
  console.log(JSON.stringify({
    scope: "upstream FlowChartNavigator.exploreByDirection only; excludes fixture construction, navigator reset, document commands, snapshots, IPC and paint",
    nodes: count, warmup, selectedId: "node-1", samplesMs: elapsed,
  }));
}
process.exit(0);
