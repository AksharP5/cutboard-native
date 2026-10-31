import { DocumentStore } from "../engine/document";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) throw new Error("Counts must be integers between 1 and 10000");
const warmup = 5, samples = 15;
for (const count of counts.length ? counts : [16, 1000, 5000]) {
  const elements = Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 50 * 120, y: Math.floor(index / 50) * 100,
    width: 100, height: 80, roughness: 0, seed: index + 1, customData: { preserved: index },
    futureProperty: { source: index },
  }));
  const elapsed: number[] = [];
  for (let index = 0; index < warmup + samples; index++) {
    const store = new DocumentStore();
    try {
      const start = performance.now();
      await store.execute("create_elements", { elements });
      if (index >= warmup) elapsed.push(performance.now() - start);
      if (store.document.elements.length !== count) throw new Error("Creation was incomplete");
    } finally { store.dispose(); }
  }
  console.log(JSON.stringify({
    scope: "complete DocumentStore.execute creation including validation, rollback capture and history; excludes fixture/store construction, snapshots, RPC and painting",
    count, warmup, samplesMs: elapsed,
  }));
}
process.exit(0);
