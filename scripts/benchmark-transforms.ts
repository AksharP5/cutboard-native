import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) {
  throw new Error("Scene sizes must be integers between 1 and 10000");
}
const warmup = 10, samples = 30;
for (const count of counts.length ? counts : [16, 1000, 5000]) {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 50 * 120, y: Math.floor(index / 50) * 100, width: 100, height: 80,
    roughness: 0, seed: index + 1,
  })) }));
  try {
    await store.execute("set_viewport", { width: 1440, height: 1200 });
    await store.execute("select", { ids: store.document.elements.map(element => element.id) });
    await store.execute("run_action", { name: "zoomToFit" });
    await store.execute("run_action", { name: "zoomOut" });
    for (const kind of ["se", "rotation"] as const) {
      const handle = (await store.snapshot(undefined, false)).ui?.handles.find(handle => handle.kind === kind);
      if (!handle) throw new Error(`Missing ${kind} transform handle`);
      const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
      await store.execute("ui.pointer", { phase: "down", x, y });
      const elapsed: number[] = [];
      for (let index = 0; index < warmup + samples; index++) {
        const start = performance.now();
        await store.execute("ui.pointer", { phase: "move", x: x + (20 + index) / store.ui.zoom, y: y + (20 + index) / store.ui.zoom });
        if (index >= warmup) elapsed.push(performance.now() - start);
      }
      await store.execute("cancel_gesture");
      const sorted = elapsed.toSorted((left, right) => left - right);
      console.log(JSON.stringify({
        scope: "complete DocumentStore.execute ui.pointer move during an active transform; excludes snapshots, subscription encoding, RPC and native paint",
        kind, elements: count, selected: count, roughness: 0, zoom: store.ui.zoom, warmup, samples,
        medianMs: (sorted[samples / 2 - 1]! + sorted[samples / 2]!) / 2, p95Ms: sorted[Math.floor(samples * .95)], minMs: sorted[0], maxMs: sorted.at(-1), samplesMs: elapsed,
      }));
    }
  } finally { store.dispose(); }
}
process.exit(0);
