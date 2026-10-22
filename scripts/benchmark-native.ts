import { createCanvas } from "@napi-rs/canvas";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error("Usage: bun scripts/benchmark-native.ts <fixture.json>");
const directory = await mkdtemp(join(tmpdir(), "cutboard-native-benchmark-"));
try {
  const cases = [];
  for (const [name, count, image] of [["diagram-5000", 5000, false], ["images-1000", 1000, true]] as const) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: Array.from({ length: count }, (_, index) => ({
        id: `box-${index}`, type: "rectangle", x: index % 100 * 140, y: Math.floor(index / 100) * 100, width: 100, height: 70,
      })) });
      await store.execute("set_viewport", { width: 1440, height: 900 });
      if (image) {
        const canvas = createCanvas(960, 960), context = canvas.getContext("2d"), pixels = context.createImageData(960, 960);
        let seed = 1;
        for (let index = 0; index < pixels.data.length; index++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          pixels.data[index] = seed >>> 24;
        }
        context.putImageData(pixels, 0, 0);
        const path = join(directory, "noise.png");
        await Bun.write(path, canvas.toBuffer("image/png"));
        await store.execute("add_image", { path, x: 200, y: 200, width: 256 });
      }
      const snapshot = await store.snapshot(undefined, false);
      const { document, layers } = snapshot;
      if (!document || !layers) throw new Error("Expected a complete source snapshot");
      cases.push({ name, snapshot: { ...snapshot, document, layers } });
    } finally { store.dispose(); }
  }
  await Bun.write(output, JSON.stringify(cases));
  console.log(JSON.stringify(cases.map(({ name, snapshot }) => ({ name, elements: snapshot.document.elements.length, layers: snapshot.layers.length }))));
} finally { await rm(directory, { recursive: true, force: true }); }
process.exit(0);
