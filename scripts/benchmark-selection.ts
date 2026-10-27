import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) {
  throw new Error("Scene sizes must be integers between 1 and 10000");
}
const warmup = 20, samples = 30;
for (const count of counts.length ? counts : [256, 5000]) {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 100 * 140, y: Math.floor(index / 100) * 100, width: 100, height: 70,
    roughness: 0, seed: index + 1,
  })) }));
  try {
    await store.execute("select", { ids: store.document.elements.map(element => element.id) });
    await store.snapshot(undefined, false);
    for (let trial = 0; trial < 3; trial++) {
      const elapsed: number[] = [];
      for (let index = 0; index < warmup + samples; index++) {
        await store.execute("set_viewport", { scrollX: index + 1 });
        const start = performance.now();
        const state = await store.snapshot(undefined, false);
        const duration = performance.now() - start;
        if (!state.ui || state.ui.selectionOutlines.length !== count) throw new Error("Incomplete selection snapshot");
        if (index >= warmup) elapsed.push(duration);
      }
      elapsed.sort((left, right) => left - right);
      console.log(JSON.stringify({
        scope: "DocumentStore.snapshot(undefined,false) after pan commands with all elements selected and warmed paint layers; excludes command execution, subscription encoding, RPC and native paint",
        elements: count, selected: count, roughness: 0, trial, warmup, samples,
        medianMs: elapsed[Math.floor(samples / 2)], p95Ms: elapsed[Math.floor(samples * .95)],
        minMs: elapsed[0], maxMs: elapsed.at(-1),
      }));
    }
  } finally { store.dispose(); }
}
process.exit(0);
