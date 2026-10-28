import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";

const counts = Bun.argv.slice(2).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) {
  throw new Error("Scene sizes must be integers between 1 and 10000");
}
const methods = ["group", "lock", "unlock", "ungroup"] as const;
const warmup = 5, samples = 20;
for (const count of counts.length ? counts : [256, 1000]) {
  const fixture = parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, type: "rectangle", x: index % 100 * 140, y: Math.floor(index / 100) * 100,
    width: 100, height: 70, roughness: 0, seed: index + 1,
  })) });
  const store = new DocumentStore(fixture);
  try {
    await store.execute("select", { ids: fixture.elements.map(element => element.id) });
    const elapsed = new Map(methods.map(method => [method, [] as number[]]));
    for (let index = 0; index < warmup + samples; index++) {
      for (const method of methods) {
        const start = performance.now();
        await store.execute(method);
        if (index >= warmup) elapsed.get(method)!.push(performance.now() - start);
      }
    }
    for (const [method, values] of elapsed) {
      values.sort((left, right) => left - right);
      console.log(JSON.stringify({
        scope: "DocumentStore.execute on all selected elements, including validation, rollback capture and history; excludes snapshots, RPC, rendering and native paint",
        method, elements: count, selected: count, warmup, samples,
        medianMs: values[Math.floor(samples / 2)], p95Ms: values[Math.floor(samples * .95)],
        minMs: values[0], maxMs: values.at(-1),
      }));
    }
  } finally { store.dispose(); }
}
process.exit(0);
