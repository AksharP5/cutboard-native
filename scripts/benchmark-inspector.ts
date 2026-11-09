import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";

const args = Bun.argv.slice(2), expanded = args.includes("--expanded");
if (args.some(arg => arg !== "--expanded" && !/^\d+$/.test(arg))) throw new Error("Usage: bun scripts/benchmark-inspector.ts [--expanded] [even element counts]");
const counts = args.filter(arg => arg !== "--expanded").map(Number);
const warmup = 10, sampleCount = 30;
for (const count of counts.length ? counts : [16, 1000, 5000]) {
  if (!Number.isSafeInteger(count) || count < 2 || count > 10_000 || count % 2) throw new Error("Element counts must be even numbers from 2 to 10000.");
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 50 * 140, y: Math.floor(index / 50) * 100,
    width: 100, height: 60, seed: index + 1, roughness: 0, groupIds: [`pair-${Math.floor(index / 2)}`],
  })) }));
  const ids = store.document.elements.map(element => element.id), initial = semanticDocumentHash(store.document);
  const execute: number[] = [], snapshot: number[] = [], total: number[] = [];
  try {
    await store.execute("set_viewport", { width: 1280, height: 800 });
    if (expanded) await store.execute("set_interface", { inspectorOpen: true });
    await store.snapshot(undefined, false);
    for (let index = 0; index < warmup + sampleCount; index++) {
      await store.execute("select", { ids: [] });
      await store.snapshot(undefined, false);
      const start = performance.now();
      await store.execute("select", { ids });
      const executed = performance.now(), state = await store.snapshot(undefined, false), finished = performance.now();
      if (!("ui" in state) || !state.ui || state.ui.selectedIds.length !== count) throw new Error("Selection differs from the fixture.");
      if (semanticDocumentHash(store.document) !== initial) throw new Error("Selection changed drawing content.");
      if (index >= warmup) { execute.push(executed - start); snapshot.push(finished - executed); total.push(finished - start); }
    }
    for (const [stage, samples] of Object.entries({ execute, snapshot, total })) {
      samples.sort((left, right) => left - right);
      console.log(JSON.stringify({ expanded, elements: count, groups: count / 2, stage, warmup, samples: samples.length,
        medianMs: samples[Math.floor(samples.length / 2)], p95Ms: samples[Math.floor(samples.length * 0.95)], minMs: samples[0], maxMs: samples.at(-1),
        scope: "Engine select and snapshot(false); excludes clearing, fixture setup, IPC and native painting",
      }));
    }
  } finally { store.dispose(); }
}
process.exit(0);
