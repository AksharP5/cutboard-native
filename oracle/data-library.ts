import { plugin } from "bun";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, TYPES, type AnyElement } from "./shape-scene";
import { brief } from "./text-scene";

// What upstream keeps to itself.
plugin({
  name: "library internals",
  setup(build) {
    build.onLoad({ filter: /packages\/excalidraw\/data\/library\.ts$/ }, async ({ path }) => ({
      loader: "ts",
      contents: `${await Bun.file(path).text()}
export const internals = { createLibraryUpdate, persistLibraryUpdate, setSaved: (hash: number) => { lastSavedLibraryItemsHash = hash; } };`,
    }));
  },
});
const library = await import("../upstream/excalidraw/packages/excalidraw/data/library");
const { internals } = library as unknown as { internals: { createLibraryUpdate: Function; persistLibraryUpdate: Function; setSaved(hash: number): void } };
const { reconcileElements } = await import("@excalidraw/excalidraw/data/reconcile");
const { restoreLibraryItems } = await import("@excalidraw/excalidraw/data/restore");
const { prepareElementsForExport } = await import("@excalidraw/excalidraw/data/index");
const { reseed } = await import("@excalidraw/common");
const { generateNKeysBetween } = await import("@excalidraw/fractional-indexing");

const r = rng(777001);
const many = <X>(count: number, one: (i: number) => X) => Array.from({ length: count }, (_, i) => one(i));
const make = elementMaker(r);
const some = <X>(items: readonly X[], chance: number) => items.filter(() => r.next() < chance);

/**
 * Two clients that went on from the same drawing, each in its own way. Every element has an index, as its type says:
 * without one upstream's comparison contradicts itself, and the order is up to the sort of the browser.
 */
const merges: unknown[] = [];
// The first call also checks the indices, once a minute, and uses up random numbers doing it.
reconcileElements([], [], {} as any);
let refused = 0;
while (merges.length < 300) {
  const count = r.int(0, 9);
  const indices = generateNKeysBetween(null, null, count);
  const base = many(count, (i) => ({ id: `e${i}`, type: "rectangle", x: 0, version: r.int(1, 3), versionNonce: r.int(0, 3), index: indices[i]! }));
  const side = (x: number) => {
    const elements = some(base, 0.8).map((e) => ({ ...e, x, version: e.version + r.pick([0, 0, 1, 2]), versionNonce: r.int(0, 3) }));
    for (const e of elements) if (r.next() < 0.15) e.index = r.pick([...indices, "a1V", "a0", "Zz", "a3l"]);
    for (let i = r.int(0, 2); i > 0; i--) elements.splice(r.int(0, elements.length), 0, { id: `${x === 1 ? "l" : r.pick(["l", "r"])}${i}`, type: "rectangle", x, version: 1, versionNonce: r.int(0, 3), index: r.pick([...indices, "a5", "a5V"]) });
    if (elements.length && r.next() < 0.1) elements.push({ ...r.pick(elements), x: x + 10 });
    return elements;
  };
  const [local, remote] = [side(1), side(2)];
  const ids = [...local, ...remote].map((e) => e.id);
  const state = { resizingElement: r.next() < 0.15 && ids.length ? { id: r.pick(ids) } : null, newElement: r.next() < 0.15 && ids.length ? { id: r.pick(ids) } : null };
  const before = structuredClone({ local, remote });
  reseed(1);
  try {
    const out = reconcileElements(local as any, remote as any, state as any);
    merges.push({ ...before, resizing: state.resizingElement?.id ?? null, drawing: state.newElement?.id ?? null, out: out.map((e: AnyElement) => [e.id, e.x, e.version, e.versionNonce, e.index]) });
  } catch {
    refused++;
  }
}

const NAMES = [undefined, "", "Cat", "Dog, big", "\u{1F408}", "\uFFFDx"];
const item = (id: string): AnyElement => ({
  id, status: r.pick(["published", "unpublished"]), created: 1700000000000, ...(r.next() < 0.6 ? { name: r.pick(NAMES.slice(1)) } : {}),
  elements: many(r.int(1, 3), (i) => ({ ...make("rectangle"), id: `${id}-${i}`, versionNonce: r.int(0, 2 ** 32 - 1), width: 50, height: 40, groupIds: [], frameId: null })),
});
const touched = (items: AnyElement[]) =>
  some(items, 0.85).map((one) => {
    const copy = structuredClone(one);
    if (r.next() < 0.2) copy.name = r.pick(NAMES);
    if (r.next() < 0.2) copy.elements[0].versionNonce = r.int(0, 2 ** 32 - 1);
    if (r.next() < 0.1) copy.elements.reverse();
    if (r.next() < 0.1) copy.elements.pop();
    if (r.next() < 0.1) copy.id = `renamed${r.int(0, 99)}`;
    return copy;
  }).filter((one) => one.elements.length);
const mark = (one: AnyElement) => [one.id, one.name ?? null, one.elements.map((e: AnyElement) => [e.id, e.versionNonce])];
const small = (one: AnyElement) => ({ ...one, elements: one.elements.map((e: AnyElement) => ({ type: e.type, id: e.id, versionNonce: e.versionNonce })) });
const shuffled = (items: AnyElement[]) => (r.next() < 0.3 ? [...items].sort(() => r.next() - 0.5) : items);
const libraries = [];
for (let i = 0; i < 120; i++) {
  const all = restoreLibraryItems(many(r.int(0, 6), (k) => item(`${r.pick(["Z", "a", "\u{1F408}", "\uFFFD"])}${k}`)) as any, "published") as AnyElement[];
  const previous = some(all, 0.7);
  const next = shuffled([...(r.next() < 0.5 ? some(all, 0.3) : []), ...touched(previous)]);
  const saved = restoreLibraryItems(r.next() < 0.2 ? next : shuffled(touched(previous.concat(some(all, 0.2)))).filter((one, k, list) => list.findIndex((other) => other.id === one.id) === k) as any, "published") as AnyElement[];
  const other = touched(all);
  const update = internals.createLibraryUpdate(previous, next);
  const hash = library.getLibraryItemsHash((r.next() < 0.2 ? next : previous) as any);
  internals.setSaved(hash);
  let written: AnyElement[] | null = null;
  const result = await internals.persistLibraryUpdate({ load: () => ({ libraryItems: structuredClone(saved) }), save: (data: AnyElement) => { written = data.libraryItems; } }, update);
  libraries.push({
    ...Object.fromEntries(Object.entries({ previous, next, saved, other }).map(([name, items]) => [name, items.map(small)])), known: hash, hash: library.getLibraryItemsHash(next as any),
    update: [update.deletedItems, update.addedItems, update.updatedItems].map((list: Map<string, unknown>) => [...list.keys()]),
    written: written && (written as AnyElement[]).map(mark), result: result.map(mark), merged: library.mergeLibraryItems(next as any, other as any).map(mark),
  });
}

const grids = many(30, () => {
  const items = many(r.int(1, 10), (k) => ({ id: `i${k}`, status: "published", created: 1, elements: many(r.int(1, 3), () => make(r.pick(TYPES))) }));
  return { items: items.map((one) => one.elements.map(brief)), out: library.distributeLibraryItemsOnSquareGrid(items as any).map((e) => [e.id, cut(e.x, 9), cut(e.y, 9)]) };
});

const attempt = (use: () => unknown) => { try { return use(); } catch (error: any) { return `! ${error.message}`; } };
const urls = [
  "https://excalidraw.com", "https://excalidraw.com/lib.excalidrawlib", "http://libraries.excalidraw.com/a/b.excalidrawlib", "https://evilexcalidraw.com/", "https://excalidraw.com.evil.com/x",
  "https://raw.githubusercontent.com/excalidraw/excalidraw-libraries/main/x.excalidrawlib", "https://raw.githubusercontent.com/excalidraw/excalidraw-libraries", "https://raw.githubusercontent.com/excalidraw/excalidraw-libraries-evil/x",
  "https://raw.githubusercontent.com/excalidraw/excalidraw-libraries//x", "https://raw.githubusercontent.com/someone/excalidraw-libraries/x", "https://raw.githubusercontent.com/excalidraw/excalidraw-libraries/../../evil/x",
  "https://EXCALIDRAW.com/x", "https://excalidraw.com:8080/x", "https://user@excalidraw.com/x", "https://excalidraw.com@evil.com/x", "javascript:alert(1)", "excalidraw.com/x", "", "https://example.com/excalidraw.com",
];
const lists = [undefined, ["example.com/"], ["http://localhost/libs/", "https://a.b/c"], []];
const allowed = lists.flatMap((list) => [...urls, "http://localhost/libs/x", "http://localhost/lib", "https://x.a.b/c/d"].map((url) => ({ list: list ?? null, url, ok: attempt(() => library.validateLibraryUrl(url, list)) === true })));
const links = [
  "https://excalidraw.com/#addLibrary=https%3A%2F%2Flibraries.excalidraw.com%2Fa.excalidrawlib&token=abc", "https://excalidraw.com/?addLibrary=https%3A%2F%2Fexcalidraw.com%2Fb", "https://excalidraw.com/?addLibrary=x#addLibrary=y",
  "https://excalidraw.com/#addLibrary=", "https://excalidraw.com/#json=1,2", "https://excalidraw.com/?addLibrary=x#token=t", "https://excalidraw.com/#addLibrary=a%2520b+c&token=", "https://excalidraw.com/", "https://excalidraw.com/#token=q&addLibrary=1&addLibrary=2",
].map((link) => {
  Object.assign(globalThis, { window: { ...globalThis.window, location: new URL(link) } });
  return { link, out: library.parseLibraryTokensFromUrl() };
});

const exports = many(250, () => {
  const elements = many(r.int(1, 9), () => ({ ...make(r.pick([...TYPES, "frame", "text"])), isDeleted: r.next() < 0.1 }) as AnyElement);
  const frames = elements.filter((e) => e.type === "frame" || e.type === "magicframe");
  const boxes = elements.filter((e) => e.type === "rectangle" || e.type === "arrow");
  for (const e of elements) {
    if (frames.length && !frames.includes(e) && r.next() < 0.4) e.frameId = r.pick(frames).id;
    if (e.type === "text" && boxes.length && r.next() < 0.6) e.containerId = r.pick(boxes).id;
  }
  const selected = r.next() < 0.3 && frames.length ? [r.pick(frames).id] : some(elements, r.pick([0, 0.3, 0.7])).map((e) => e.id);
  const only = r.next() < 0.8;
  const out = prepareElementsForExport(elements as any, { selectedElementIds: Object.fromEntries(selected.map((id) => [id, true as const])) }, only);
  return { elements: elements.map(brief), selected, only, out: out.exportedElements.map((e) => e.id), frame: out.exportingFrame?.id ?? null };
});

writeFixture("data", "library", { merges, libraries, grids, allowed, links, exports });
console.log(merges.length, "merges,", refused, "refused;", libraries.length, "libraries,", libraries.filter((l) => l.written).length, "written;", grids.length, "grids;",
  allowed.length, "urls,", allowed.filter((a) => a.ok).length, "allowed;", exports.length, "exports,", exports.filter((e) => e.frame).length, "of a frame");
