import { DocumentStore } from "../engine/document";
import { StateSubscription } from "../engine/subscription";

const history = process.argv.includes("--history");
const counts = process.argv.slice(2).filter(argument => argument !== "--history").map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) throw new Error("Scene sizes must be integers between 1 and 10000");
function statistics(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  return { medianMs: +sorted[Math.floor(sorted.length / 2)]!.toFixed(2), p95Ms: +sorted[Math.floor(sorted.length * 0.95)]!.toFixed(2) };
}
function heapMiB() { Bun.gc(true); return +(process.memoryUsage().heapUsed / 1048576).toFixed(2); }

for (const count of counts.length ? counts : [1000, 5000]) {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: (index % 100) * 140, y: Math.floor(index / 100) * 100, width: 100, height: 70,
  })) });
  if (history) {
    const createdHeapMiB = heapMiB(), executeMs: number[] = [], undoMs: number[] = [];
    for (let index = 0; index < 100; index++) {
      const element = index % count, start = performance.now();
      await store.execute("update_elements", { updates: [{ id: `box-${element}`, fields: { x: (element % 100) * 140 + Math.floor(index / count) + 1 } }] });
      executeMs.push(performance.now() - start);
    }
    const retainedHeapMiB = heapMiB();
    for (let index = 0; index < 100; index++) {
      const start = performance.now(); await store.execute("undo"); undoMs.push(performance.now() - start);
    }
    if (store.document.elements.some(element => element.isDeleted || element.x !== (Number(element.id.slice(4)) % 100) * 140)) throw new Error("History benchmark did not restore the original scene");
    console.log(JSON.stringify({
      mode: "history", scope: "DocumentStore.execute only; excludes RPC, rendering and file IO", elements: count, edits: 100,
      createdHeapMiB, retainedHeapMiB, retainedHeapGrowthMiB: +(retainedHeapMiB - createdHeapMiB).toFixed(2),
      execute: statistics(executeMs), undo: statistics(undoMs),
    }));
    continue;
  }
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
  console.log(JSON.stringify({
    elements: count, firstRenderMs: +firstRenderMs.toFixed(2), snapshotBytes, eventBytes,
    reductionPercent: +(100 * (1 - eventBytes / snapshotBytes)).toFixed(2),
    medianExecuteMs: statistics(samples.map(sample => sample.executeMs)).medianMs,
    medianSnapshotMs: statistics(samples.map(sample => sample.snapshotMs)).medianMs,
    medianEncodeMs: statistics(samples.map(sample => sample.encodeMs)).medianMs,
  }));
}
process.exit(0);
