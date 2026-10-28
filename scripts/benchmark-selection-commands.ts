import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) {
  throw new Error("Scene sizes must be integers between 1 and 10000");
}
const warmup = 10, samples = 30;
for (const count of counts.length ? counts : [16, 1000, 5000]) {
  const fixture = parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 100 * 140, y: Math.floor(index / 100) * 100,
    width: 100, height: 70, roughness: 0, seed: index + 1,
  })) });
  const store = new DocumentStore(fixture);
  try {
    const ids = fixture.elements.map(element => element.id);
    for (const method of ["select", "get_selection"] as const) {
      const elapsed: number[] = [];
      for (let index = 0; index < warmup + samples; index++) {
        const start = performance.now();
        await store.execute(method, method === "select" ? { ids } : {});
        if (index >= warmup) elapsed.push(performance.now() - start);
      }
      elapsed.sort((left, right) => left - right);
      console.log(JSON.stringify({
        scope: "DocumentStore.execute selecting or reading all elements; excludes snapshots, RPC, rendering and native paint",
        method, elements: count, selected: count, warmup, samples,
        medianMs: elapsed[Math.floor(samples / 2)], p95Ms: elapsed[Math.floor(samples * .95)],
        minMs: elapsed[0], maxMs: elapsed.at(-1),
      }));
    }
  } finally { store.dispose(); }
}
process.exit(0);
