import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { writeFixture } from "./fixture";
import { withBrowserText } from "./text-metrics";

process.env.MODE = "test";
console.error = () => {};
const { reseed } = await import("@excalidraw/common");
const { restoreElements } = await import("../upstream/excalidraw/packages/excalidraw/data/restore");

type Case = [elements: string, existing: string, options: object, seed: number, restored: string, migrations: unknown];
const { cases } = JSON.parse(readFileSync(resolve(import.meta.dir, "../app/model/fixtures/restore.json"), "utf8")) as { cases: Case[] };

/** Texts long enough to wrap in place of a few of the generated ones, and none that needs a font only a system has. */
const TEXTS: Record<string, string> = {
  hello: "The quick brown fox jumps over a lazy dog", "é日本😀": "déjà vu, naïve", "\u2028\u0007": "one\ntwo three four",
};
const retext = (json: string) =>
  JSON.stringify(JSON.parse(json), (key, value) => (["text", "originalText"].includes(key) ? (TEXTS[value] ?? value) : value));

const seen = new Set<string>();
const scenes = cases.filter(([elements, existing]) => !seen.has(elements + existing) && seen.add(elements + existing));
const restored = await withBrowserText(() =>
  scenes.flatMap(([source, other, , seed], i) => {
    const elements = retext(source);
    const existing = JSON.parse(other);
    const options = { repairBindings: true, refreshDimensions: true, deleteInvisibleElements: i % 3 === 0 };
    reseed(seed);
    try {
      const after = restoreElements(JSON.parse(elements), existing.length ? existing : null, options);
      return [{ elements, existing: other, invisible: options.deleteInvisibleElements, seed, after: JSON.parse(JSON.stringify(after)) }];
    } catch {
      return [];
    }
  }),
);
writeFixture("shape", "restore", restored);
console.log(`${restored.length} of ${scenes.length} scenes`);
