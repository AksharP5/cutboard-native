import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { startServer } from "../engine/server";
import { LibraryStore } from "../engine/library";
import { LocaleStore } from "../engine/locale";
import { PreferencesStore } from "../engine/preferences";
import { EngineClient } from "../agent/client";

const directory = await mkdtemp(join(tmpdir(), "cutboard-attachment-"));
const count = 5000, warmup = 10, samples = 30;
const fixture = new DocumentStore(parseDocument({ type: "excalidraw", elements: Array.from({ length: count }, (_, index) => ({
  id: `box-${index}`, type: "rectangle", x: index % 100 * 140, y: Math.floor(index / 100) * 100,
  width: 100, height: 70, roughness: 0, seed: index + 1,
})) }));
const file = join(directory, "drawing.excalidraw");
await Bun.write(file, JSON.stringify(fixture.document));
fixture.dispose();
const server = await startServer({ file, socket: join(directory, "engine.sock"), autosave: false,
  library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "preferences")), preferences: new PreferencesStore(join(directory, "preferences")) });
try {
  await server.store.execute("select", { ids: server.store.document.elements.map(element => element.id) });
  await server.store.snapshot(undefined, false);
  for (let trial = 0; trial < 3; trial++) {
    const elapsed: number[] = [];
    for (let index = 0; index < warmup + samples; index++) {
      const client = await EngineClient.connect({ socket: server.socketPath, start: false });
      try {
        const start = performance.now();
        await client.call("subscribe", { incremental: true, embedPatches: true });
        if (index >= warmup) elapsed.push(performance.now() - start);
      } finally { client.close(); }
    }
    elapsed.sort((left, right) => left - right);
    console.log(JSON.stringify({
      scope: "subscribe reply on an established Unix socket to a warm engine, including snapshot work, serialization, transport and reply parsing; excludes engine/client startup, connection handshake and native paint",
      elements: count, selected: count, roughness: 0, trial, warmup, samples,
      medianMs: elapsed[Math.floor(samples / 2)], p95Ms: elapsed[Math.floor(samples * .95)],
      minMs: elapsed[0], maxMs: elapsed.at(-1),
    }));
  }
} finally {
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
process.exit(0);
