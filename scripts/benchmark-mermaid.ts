import { parseMermaidElements } from "../engine/mermaid";

const definition = "flowchart LR\nA[WWWWWWWWWW] --> B[iiiiiiiiii]";
await parseMermaidElements(definition);
const samples: number[] = [];
for (let index = 0; index < 4; index++) {
  const start = performance.now();
  await parseMermaidElements(definition);
  samples.push(performance.now() - start);
}
console.log(JSON.stringify({
  scope: "warm parent and parser bundle; complete parseMermaidElements including a fresh Chromium process per import",
  warmup: 1, samplesMs: samples,
}));
process.exit(0);
