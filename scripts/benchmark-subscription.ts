import { createCanvas } from "@napi-rs/canvas";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { StateSubscription } from "../engine/subscription";

const commands = Bun.argv.includes("--commands");
const files: Record<string, { id: string; created: number; mimeType: string; dataURL: string }> = {};
for (let index = 0; index < 8; index++) {
  const canvas = createCanvas(512, 512), context = canvas.getContext("2d");
  const pixels = context.createImageData(512, 512);
  let seed = index + 1;
  for (let offset = 0; offset < pixels.data.length; offset += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels.data[offset] = seed & 255;
    pixels.data[offset + 1] = seed >>> 8 & 255;
    pixels.data[offset + 2] = seed >>> 16 & 255;
    pixels.data[offset + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  const id = `image-${index}`;
  files[id] = { id, created: 1, mimeType: "image/png", dataURL: canvas.toDataURL("image/png") };
}
const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
  ...Array.from({ length: 16 }, (_, index) => ({ id: `image-element-${index}`, type: "image", fileId: `image-${index % 8}`,
    x: index * 180, y: 0, width: 160, height: 160, status: "saved" })),
  ...Array.from({ length: 240 }, (_, index) => ({ id: `box-${index}`, type: "rectangle",
    x: index % 20 * 180, y: 200 + Math.floor(index / 20) * 120, width: 100, height: 70 })),
], files }));
try {
  const state = await store.snapshot(undefined, false);
  if (!state.document) throw new Error("Expected a complete source snapshot");
  const warmup = 20, samples = 60;
  for (let trial = 0; trial < 3; trial++) {
    const cursor: StateSubscription | null = commands ? null : new StateSubscription(state);
    const elapsed: number[] = [];
    let patchBytes = 0;
    for (let index = 0; index < warmup + samples; index++) {
      if (cursor) {
        state.revision++;
        state.ui.scrollX++;
        state.document.appState.scrollX = state.ui.scrollX;
      }
      const start = performance.now();
      const event = cursor?.encode(state);
      if (commands) await store.execute("set_viewport", { scrollX: trial * (warmup + samples) + index + 1 });
      const duration = performance.now() - start;
      if (index < warmup) continue;
      elapsed.push(duration);
      if (event && (Object.keys(event.patch.document.files.upsert).length || event.patch.document.files.removed.length)) {
        throw new Error("Pan replay unexpectedly changed image files");
      }
      if (event) patchBytes = Buffer.byteLength(JSON.stringify(event));
    }
    elapsed.sort((a, b) => a - b);
    console.log(JSON.stringify({ scope: commands ? "DocumentStore.execute(set_viewport) only; excludes snapshots, rendering, wire serialization, RPC and native paint"
      : "StateSubscription.encode on replayed source snapshot; excludes commands, rendering, wire serialization, RPC and native paint",
      trial, elements: state.document.elements.length, imageFiles: Object.keys(files).length,
      fileBytes: Buffer.byteLength(JSON.stringify(files)), ...(cursor ? { patchBytes } : {}), warmup, samples,
      medianMs: elapsed[Math.floor(samples / 2)], p95Ms: elapsed[Math.floor(samples * 0.95)], minMs: elapsed[0], maxMs: elapsed.at(-1) }));
  }
} finally { store.dispose(); }
