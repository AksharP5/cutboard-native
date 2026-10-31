import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { createNativeCanvas } from "../engine/upstream";

const method = Bun.argv[2] ?? "uncrop_images";
if (method !== "batch" && method !== "uncrop_images") throw new Error("Mode must be batch or uncrop_images");
const counts = Bun.argv.slice(3).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 1000)) throw new Error("Comparison sizes must be integers between 1 and 1000");
const canvas = createNativeCanvas(4, 4), context = canvas.getContext("2d");
context.fillStyle = "red"; context.fillRect(0, 0, 4, 4);
const warmup = 3, samples = 9;
for (const count of counts.length ? counts : [16, 1000]) {
  const elements = Array.from({ length: count }, (_, index) => ({
    id: `image-${index}`, type: "image", x: index % 20 * 100, y: Math.floor(index / 20) * 100, width: 40, height: 40,
    fileId: "pixels", status: "saved", scale: [1, 1], roughness: 0, seed: index + 1,
    crop: { x: 1, y: 1, width: 2, height: 2, naturalWidth: 4, naturalHeight: 4 },
  }));
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements, files: {
    pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL: canvas.toDataURL("image/png") },
  } }));
  try {
    const ids = elements.map(element => element.id);
    const params = method === "batch" ? { commands: ids.map(id => ({ method: "uncrop_image", params: { id } })) } : { ids };
    const elapsed: number[] = [];
    for (let index = 0; index < warmup + samples; index++) {
      const start = performance.now();
      await store.execute(method, params);
      if (index >= warmup) elapsed.push(performance.now() - start);
      if (store.document.elements.some(element => element.type === "image" && element.crop !== null)) throw new Error("Crop reset was incomplete");
      await store.execute("undo");
    }
    console.log(JSON.stringify({
      scope: "complete DocumentStore.execute crop reset including validation, capture and history; excludes parameter construction, snapshots, RPC and native paint",
      method, images: count, warmup, samplesMs: elapsed,
    }));
  } finally { store.dispose(); }
}
process.exit(0);
