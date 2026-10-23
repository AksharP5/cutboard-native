import { DocumentStore } from "../engine/document";
import { StateSubscription } from "../engine/subscription";
import { parseDocument } from "../engine/files";

const history = process.argv.includes("--history");
const pipeline = process.argv.includes("--pipeline");
const commands = process.argv.includes("--commands") || pipeline;
if (history && commands) throw new Error("Choose either --history, --commands or --pipeline");
const counts = process.argv.slice(2).filter(argument => !["--history", "--commands", "--pipeline"].includes(argument)).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) throw new Error("Scene sizes must be integers between 1 and 10000");
function statistics(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  return { medianMs: +sorted[Math.floor(sorted.length / 2)]!.toFixed(2), p95Ms: +sorted[Math.floor(sorted.length * 0.95)]!.toFixed(2) };
}
function heapMiB() { Bun.gc(true); return +(process.memoryUsage().heapUsed / 1048576).toFixed(2); }

function commandFixture(count: number) {
  const elements = Array.from({ length: count }, (_, index) => {
    const x = (Math.floor(index / 5) % 20) * 360, y = Math.floor(index / 100) * 180;
    const common = { id: `item-${index}`, x, y, customData: { fixture: "command-benchmark", order: index } };
    switch (index % 5) {
      case 0: return { ...common, type: "rectangle", width: 140, height: 80, boundElements: [{ id: `item-${index + 1}`, type: "text" }] };
      case 1: return { ...common, type: "text", width: 120, height: 25, text: `Node ${index}`, containerId: `item-${index - 1}` };
      case 2: return { ...common, type: "arrow", x: x + 145, y: y + 40, width: 120, height: 0, points: [[0, 0], [120, 0]] };
      case 3: return { ...common, type: "diamond", x: x + 270, width: 60, height: 80 };
      default: return { ...common, type: "freedraw", y: y + 120, width: 100, height: 30,
        points: Array.from({ length: 24 }, (_, sample) => [sample * 4, Math.sin(sample / 4) * 15]), simulatePressure: true };
    }
  });
  return new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "cutboard-command-benchmark", elements, appState: {}, files: {} }));
}

async function benchmarkCommands(count: number) {
  const owner = { clientId: "benchmark" };
  const scope = pipeline
    ? "In-memory execute, then snapshot(false) and subscription encoding plus JSON serialization when the revision changes; excludes RPC, file IO and native paint"
    : "DocumentStore.execute only; excludes RPC, snapshots, rendering and file IO";
  const run = async (name: string, setup: (store: DocumentStore) => Promise<void>, command: (store: DocumentStore, index: number) => Promise<unknown>, samples = 100, warmup = 20) => {
    const store = commandFixture(count), elapsed: number[] = [], snapshotMs: number[] = [], encodeMs: number[] = [];
    try {
      await setup(store);
      const initial = pipeline ? await store.snapshot(undefined, false) : null;
      if (initial && !initial.document) throw new Error("Expected a complete snapshot");
      const cursor = initial?.document ? new StateSubscription(initial) : null;
      let eventBytes = 0;
      for (let index = 0; index < warmup + samples; index++) {
        const revision = store.revision, start = performance.now();
        await command(store, index);
        const executed = performance.now();
        if (index >= warmup) elapsed.push(executed - start);
        if (cursor && store.revision !== revision) {
          const state = await store.snapshot(undefined, false), rendered = performance.now();
          if (!state.document) throw new Error("Expected a complete snapshot");
          eventBytes = Buffer.byteLength(JSON.stringify(cursor.encode(state)));
          if (index >= warmup) { snapshotMs.push(rendered - executed); encodeMs.push(performance.now() - rendered); }
        }
      }
      const execute = { totalMs: +elapsed.reduce((sum, value) => sum + value, 0).toFixed(2), ...statistics(elapsed) };
      console.log(JSON.stringify({ mode: pipeline ? "pipeline" : "commands", scope, elements: count, name, warmup, samples,
        ...(cursor ? { execute, publications: snapshotMs.length, eventBytes,
          snapshot: snapshotMs.length ? statistics(snapshotMs) : null, encode: encodeMs.length ? statistics(encodeMs) : null } : execute),
      }));
    } finally { store.dispose(); }
  };
  await run("idle-selection", async () => {}, (store, index) => store.execute("ui.pointer", { phase: "move", x: -300 + index, y: -300 }, owner));
  await run("idle-rectangle", async store => { await store.execute("set_tool", { tool: "rectangle" }, owner); },
    (store, index) => store.execute("ui.pointer", { phase: "move", x: -300 + index, y: -300 }, owner));
  await run("pan", async () => {}, store => store.execute("ui.scroll", { deltaX: 2, deltaY: -3 }, owner));
  await run("viewport-pan", async () => {}, (store, index) => store.execute("set_viewport", { scrollX: index * 2, scrollY: index * -3 }, owner));
  await run("draw-rectangle", async store => {
    await store.execute("set_tool", { tool: "rectangle" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: -300, y: -300 }, owner);
  }, (store, index) => store.execute("ui.pointer", { phase: "move", x: -200 + index / 2, y: -240 + index / 3 }, owner));
  await run("move-bound-node", async store => {
    await store.execute("select", { ids: ["item-0"] }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 5, y: 5 }, owner);
  }, (store, index) => store.execute("ui.pointer", { phase: "move", x: 25 + index / 2, y: 25 + index / 3 }, owner));
  if (!pipeline) await run("long-freehand-sample", async store => {
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: -600, y: -600, pressure: .2 }, owner);
  }, (store, index) => store.execute("ui.pointer", { phase: "move", x: -600 + index / 4, y: -600 + Math.sin(index / 12) * 50, pressure: (index % 9 + 1) / 10 }, owner), 1419, 0);
  const moves = Array.from({ length: 1419 }, (_, index) => ({
    x: -600 + index / 4, y: -600 + Math.sin(index / 12) * 50, pressure: (index % 9 + 1) / 10,
  }));
  await run("long-freehand-chunk", async store => {
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: -600, y: -600, pressure: .2 }, owner);
  }, (store, index) => store.execute("ui.pointer_moves", { moves: moves.slice(index * 64, (index + 1) * 64) }, owner), Math.ceil(moves.length / 64), 0);
}

for (const count of counts.length ? counts : [1000, 5000]) {
  if (commands) { await benchmarkCommands(count); continue; }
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
