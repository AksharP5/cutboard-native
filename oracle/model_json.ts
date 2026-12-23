import { serializeAsJSON, serializeLibraryAsJSON } from "../upstream/excalidraw/packages/excalidraw/data/json";
import { writeFixture } from "./fixture";
import { generator, setup } from "./model_random";

setup();
const g = generator(4242);

const file = (id: string, extra: object = {}) => ({ mimeType: "image/png", id, dataURL: `data:image/png;base64,${btoa(`png ${id}`)}`, created: 1700000000123, lastRetrieved: 1700000000456, ...extra });
const fileSets = [
  {},
  { file1: file("file1"), file2: file("file2", { version: 3 }), unused: file("unused") },
  { file1: { ...file("file1"), dataURL: "data:image/svg+xml,%3Csvg%3E", mimeType: "image/svg+xml", future: { a: 1 } }, 12: file("12"), 3: file("3") },
  { file1: { id: "file1", created: 5, dataURL: "data:image/jpeg;base64,AAAA", mimeType: "image/png" }, file2: { dataURL: "nonsense", mimeType: "", id: "other" } },
];
const states = [
  { gridSize: 20, gridStep: 5, gridModeEnabled: false, viewBackgroundColor: "#ffffff", lockedMultiSelections: {} },
  { viewBackgroundColor: "#f8f9fa", gridSize: null },
  { gridModeEnabled: true, gridStep: 7, lockedMultiSelections: { b: true, 10: true, 9: true } },
  {},
];

/** `[text, what upstream saves after opening it, or null when that is the same text]`. */
const documents: unknown[] = [];
for (let i = 0; i < 85; i++) {
  const much = g.pick([0, 0, 0.05, 0.3]);
  const elements = i < 13 ? [g.element(g.types[i]!, "only")] : g.scene(g.int(1, 9)).map((e) => (much ? g.damage(e, much) : e));
  if (i === 20) elements.push({ type: "future-type", id: "z", x: 1, points: [[1, 2]], 5: 1 });
  const images = elements.filter((e) => e.type === "image");
  if (images.length && i % 7 === 0) images[0]!.fileId = "12";
  const data = { type: "excalidraw", version: 2, source: "https://example.org", elements, appState: g.pick(states), files: g.pick(fileSets) };
  const text = g.pick([() => JSON.stringify(data, null, 2), () => JSON.stringify(data), () => JSON.stringify(data, null, "\t").replace(/é/g, "\\u00e9").replace(/😀/gu, "\\ud83d\\ude00")])();
  const parsed = JSON.parse(text);
  const saved = serializeAsJSON(parsed.elements, parsed.appState, parsed.files, "local");
  documents.push([text, saved === text.replace("https://example.org", "https://excalidraw.com") ? null : saved]);
}

const libraries: unknown[] = [];
for (let i = 0; i < 30; i++) {
  const items = Array.from({ length: g.int(0, 4) }, (_, k) => {
    const item: any = { status: g.pick(["published", "unpublished"]), elements: g.scene(g.int(1, 4)), id: `item${k}`, created: 1700000000000 + k };
    if (g.chance(0.3)) item.name = "Name é";
    if (g.chance(0.1)) item.error = "bad";
    if (g.chance(0.2)) item.future = [1, { x: null }];
    return g.chance(0.3) ? Object.fromEntries(Object.entries(item).sort(() => g.next() - 0.5)) : item;
  });
  const text = JSON.stringify({ type: "excalidrawlib", version: 2, source: "x", libraryItems: items });
  libraries.push([text, serializeLibraryAsJSON(JSON.parse(text).libraryItems)]);
}

const invalid = ["", "null", "[]", "{", "{}", '{"type":"excalidraw","elements":{}}', '{"type":"other"}', '{"type":"excalidraw","elements":[],"appState":5}', '{"type":"excalidrawlib","version":3}', '{"type":"excalidraw"} x'];
writeFixture("model", "json", { documents, libraries, invalid });
