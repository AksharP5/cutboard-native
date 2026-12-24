/** Writes a document of 10,000 elements for the benchmarks of `app/render`: `bun oracle/render-bench-scene.ts <file>`. */
import { writeFileSync } from "node:fs";
import { rng } from "./fixture";
import { randomScene } from "./render-scene";

const { elements, files } = randomScene(rng(77), 8600, { area: 6400, frames: false, opacity: true });
writeFileSync(process.argv[2]!, JSON.stringify({ type: "excalidraw", version: 2, source: "x", elements, appState: {}, files }));
console.log(elements.length);
