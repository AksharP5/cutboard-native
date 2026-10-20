import { DocumentStore } from "../engine/document";
import { StateSubscription } from "../engine/subscription";

const counts = process.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) throw new Error("Scene sizes must be integers between 1 and 10000");
for (const count of counts.length ? counts : [1000, 5000]) {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: (index % 100) * 140, y: Math.floor(index / 100) * 100, width: 100, height: 70,
  })) });
  const start = performance.now();
  const initial = await store.snapshot(undefined, false);
  if (!initial.document) throw new Error("Expected a complete snapshot");
  const firstRenderMs = performance.now() - start;
  const cursor = new StateSubscription(initial);
  const snapshotBytes = Buffer.byteLength(JSON.stringify(initial));
  await store.execute("select", { ids: ["box-0"] });
  await store.execute("ui.pointer", { phase: "down", x: 10, y: 10 });
  const samples = [];
  let eventBytes = 0;
  for (let index = 0; index < 10; index++) {
    const before = performance.now();
    await store.execute("ui.pointer", { phase: "move", x: 30 + index * 5, y: 30 + index * 5 });
    const executed = performance.now();
    const state = await store.snapshot(undefined, false);
    if (!state.document) throw new Error("Expected a complete snapshot");
    const rendered = performance.now();
    eventBytes = Buffer.byteLength(JSON.stringify(cursor.encode(state)));
    samples.push({ executeMs: executed - before, snapshotMs: rendered - executed, encodeMs: performance.now() - rendered });
  }
  const median = (values: number[]) => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!.toFixed(2);
  console.log(JSON.stringify({
    elements: count, firstRenderMs: +firstRenderMs.toFixed(2), snapshotBytes, eventBytes,
    reductionPercent: +(100 * (1 - eventBytes / snapshotBytes)).toFixed(2),
    medianExecuteMs: median(samples.map(sample => sample.executeMs)),
    medianSnapshotMs: median(samples.map(sample => sample.snapshotMs)),
    medianEncodeMs: median(samples.map(sample => sample.encodeMs)),
  }));
}
process.exit(0);
