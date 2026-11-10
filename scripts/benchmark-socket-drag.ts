import { createConnection } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// End-to-end latency as the native app sees it: a real engine socket, an incremental
// subscription, and one request per pointer move or scroll, timed until its patch.
// Usage: bun scripts/benchmark-socket-drag.ts [drag|pan] [--freehand] [elements...]
const [mode = "drag", ...options] = Bun.argv.slice(2);
if (mode !== "drag" && mode !== "pan") throw new Error("Mode must be drag or pan");
const freehand = options.includes("--freehand");
const sizes = options.filter(option => option !== "--freehand");
const counts = (sizes.length ? sizes : ["1000", "5000"]).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 2 || count > 20_000)) throw new Error("Scene sizes must be integers between 2 and 20000");

const directory = await mkdtemp(join(tmpdir(), "cutboard-socket-benchmark-"));
// Keep recovery journals for the throwaway drawing out of the real state directory.
process.env.XDG_STATE_HOME = join(directory, "state");
const { startServer } = await import("../engine/server");
const { semanticDocumentHash } = await import("../engine/history");
const warmup = 20, samples = 60;
try {
  for (const count of counts) {
    const engine = await startServer({ socket: join(directory, `${count}.sock`), file: join(directory, `${count}.excalidraw`), autosave: false });
    const socket = createConnection(engine.socketPath);
    try {
      await new Promise(resolve => socket.once("connect", resolve));
      let buffered = "", nextId = 1, patchBytes = 0, patches = 0;
      let patchArrived: (() => void) | undefined;
      const waiting = new Map<number, (reply: { error?: unknown }) => void>();
      socket.on("data", data => {
        buffered += data;
        for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          const message = JSON.parse(line);
          if (message.event) { patchBytes += line.length; patches++; patchArrived?.(); }
          else if (message.id !== null) waiting.get(message.id)?.(message);
        }
      });
      const call = async (method: string, params: object = {}) => {
        const id = nextId++;
        const reply = await new Promise<{ error?: unknown }>(resolve => {
          waiting.set(id, resolve);
          socket.write(`${JSON.stringify({ id, method, params })}\n`);
        });
        waiting.delete(id);
        if (reply.error) throw new Error(`${method}: ${JSON.stringify(reply.error)}`);
      };
      await call("set_viewport", { width: 1440, height: 900 });
      const elements = Array.from({ length: count }, (_, index) => ({ id: `box-${index}`, type: freehand && index !== 1 ? "freedraw" : index % 3 === 0 ? "ellipse" : "rectangle",
        x: index % 100 * 140, y: Math.floor(index / 100) * 100, width: 100, height: 70, roughness: 0, seed: index + 1,
        ...(freehand && index !== 1 ? { points: Array.from({ length: 256 }, (_, sample) => [sample / 255 * 100, Math.sin(sample / 8) * 30]), simulatePressure: true } : {}) }));
      for (let index = 0; index < elements.length; index += 5000) await call("create_elements", { elements: elements.slice(index, index + 5000) });
      await call("set_viewport", { zoom: 0.3, scrollX: 0, scrollY: 0 });
      await call("select", { ids: [] });
      await call("subscribe", { incremental: true, embedPatches: true });
      const originalHash = semanticDocumentHash(engine.store.document);
      if (mode === "drag") await call("ui.pointer", { phase: "down", x: 140, y: 35, button: 0 });
      const times: number[] = [], bytes: number[] = [];
      for (let step = 1; step <= warmup + samples; step++) {
        const before = patchBytes, expected = patches + 1, start = performance.now();
        // The engine replies first and then broadcasts, so a step ends when its patch arrives.
        const patched = new Promise<void>(resolve => { patchArrived = () => { if (patches >= expected) resolve(); }; });
        if (mode === "drag") await call("ui.pointer", { phase: "move", x: 140 + step * 3, y: 35 + step * 2 });
        else await call("ui.scroll", { deltaX: 3, deltaY: 2 });
        await patched;
        if (step > warmup) { times.push(performance.now() - start); bytes.push(patchBytes - before); }
      }
      if (mode === "drag") {
        await call("ui.pointer", { phase: "up", x: 140 + (warmup + samples) * 3, y: 35 + (warmup + samples) * 2 });
        const moved = engine.store.document.elements.find(element => element.id === "box-1");
        if (moved?.x !== 140 + (warmup + samples) * 3 || moved.y !== (warmup + samples) * 2) throw new Error("Benchmark did not drag its target to the expected position");
        await call("undo");
      }
      if (semanticDocumentHash(engine.store.document) !== originalHash) throw new Error("Benchmark changed document content after navigation or one drag undo");
      times.sort((left, right) => left - right); bytes.sort((left, right) => left - right);
      console.log(JSON.stringify({ mode, scenario: freehand ? "freehand" : "shapes", elements: count, warmup, samples, medianMs: +times[samples >> 1]!.toFixed(2),
        p95Ms: +times[Math.floor(samples * 0.95)]!.toFixed(2), medianPatchBytes: bytes[samples >> 1] }));
    } finally {
      socket.destroy();
      await engine.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
