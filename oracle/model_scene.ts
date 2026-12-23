import * as common from "@excalidraw/common";
import * as el from "@excalidraw/element";
import * as fractional from "@excalidraw/fractional-indexing";

import * as state from "../upstream/excalidraw/packages/excalidraw/appState";
import { rng, writeFixture } from "./fixture";

process.env.MODE = "test";
console.error = () => {};
const E = el as any;
const r = rng(77001);
const json = (v: unknown) => JSON.stringify(v);
const pretty = (v: unknown) => JSON.stringify(v, null, 2);
const maybe = <T>(p: number, value: () => T): T | undefined => (r.next() < p ? value() : undefined);
const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const num = () => r.pick([() => r.int(-500, 500), () => r.range(-500, 500), () => 0])();
const color = () => r.pick(["#1e1e1e", "transparent", "#e03131", "#ffec99", "#ff000000", "", "#A5D8FF"]);
const points = () => Array.from({ length: r.int(1, 5) }, (_, i) => (i ? [num(), num()] : [0, 0]));

/** The first number `measureText` would be asked for; the constructor takes the size as an argument in Blood. */
let nextSize = { width: 0, height: 0 };
el.setCustomTextMetricsProvider({ getLineWidth: () => nextSize.width });

const base = () =>
  clean({
    x: num(),
    y: num(),
    width: maybe(0.7, () => Math.abs(num())),
    height: maybe(0.7, () => Math.abs(num())),
    angle: maybe(0.3, () => r.range(0, 6)),
    strokeColor: maybe(0.5, color),
    backgroundColor: maybe(0.5, color),
    fillStyle: maybe(0.5, () => r.pick(["hachure", "cross-hatch", "solid", "zigzag"])),
    strokeWidth: maybe(0.5, () => r.pick([1, 2, 4])),
    strokeStyle: maybe(0.5, () => r.pick(["solid", "dashed", "dotted"])),
    roughness: maybe(0.5, () => r.int(0, 2)),
    opacity: maybe(0.5, () => r.int(0, 100)),
    groupIds: maybe(0.3, () => ["g1", "g2"]),
    frameId: maybe(0.3, () => r.pick(["f1", null])),
    index: maybe(0.2, () => "a5"),
    roundness: maybe(0.5, () => r.pick([null, { type: 3 }, { type: 2, value: 12 }])),
    boundElements: maybe(0.3, () => r.pick([null, [], [{ id: "t1", type: "text" }]])),
    link: maybe(0.3, () => r.pick([null, "https://a.b"])),
    locked: maybe(0.3, () => true),
    customData: maybe(0.2, () => ({ a: [1, { b: null }] })),
    id: maybe(0.3, () => "given"),
    seed: maybe(0.3, () => r.int(1, 1e9)),
    version: maybe(0.2, () => r.int(1, 90)),
    versionNonce: maybe(0.2, () => r.int(1, 1e9)),
  }) as any;

const constructed: unknown[] = [];
const build = (name: string, opts: any, run: () => unknown, size?: unknown) => {
  common.reseed(constructed.length + 1);
  constructed.push([name, json(opts), opts.seed ?? null, opts.baseHeight ?? null, size ?? null, json(run())]);
};
for (let i = 0; i < 22; i++) {
  for (const type of ["rectangle", "diamond", "ellipse", "selection"]) {
    const opts = { ...base(), type, ...clean({ arc: type === "ellipse" ? maybe(0.6, () => ({ start: r.range(-9, 9), sweep: r.range(-1, 8) })) : undefined }) };
    build("newElement", opts, () => E.newElement(structuredClone(opts)));
  }
  const note = { ...base(), type: "stickynote", ...clean({ baseHeight: maybe(0.4, () => r.int(10, 300)) }) };
  build("newStickyNoteElement", note, () => E.newStickyNoteElement(structuredClone(note)));
  const embed = { ...base(), type: "embeddable" };
  build("newEmbeddableElement", embed, () => E.newEmbeddableElement(structuredClone(embed)));
  const iframe = { ...base(), type: "iframe" };
  build("newIframeElement", iframe, () => E.newIframeElement(structuredClone(iframe)));
  const frame = { ...base(), ...clean({ name: maybe(0.6, () => r.pick(["Frame", "", "Ünï"])) }) };
  build("newFrameElement", { ...frame, type: "frame" }, () => E.newFrameElement(structuredClone(frame)));
  build("newMagicFrameElement", { ...frame, type: "magicframe" }, () => E.newMagicFrameElement(structuredClone(frame)));
  const lines = r.int(1, 3);
  const text = Array.from({ length: lines }, () => r.pick(["hi", "a\tb", "x y", "é"])).join(r.pick(["\n", "\r\n", "\r"]));
  const words = {
    ...base(),
    text,
    ...clean({
      originalText: maybe(0.3, () => "original"),
      fontSize: maybe(0.6, () => r.pick([16, 20, 28.5])),
      fontFamily: maybe(0.6, () => r.pick([1, 5, 8, "google:Roboto"])),
      textAlign: maybe(0.6, () => r.pick(["left", "center", "right"])),
      verticalAlign: maybe(0.6, () => r.pick(["top", "middle", "bottom"])),
      containerId: maybe(0.4, () => r.pick(["c1", null, ""])),
      autoResize: maybe(0.3, () => false),
      labelPosition: maybe(0.2, () => 0.25),
      baseFontSize: maybe(0.2, () => 32),
      lineHeight: 1.3,
    }),
  } as any;
  nextSize = { width: r.range(5, 400), height: 0 };
  common.reseed(constructed.length + 1);
  const made = E.newTextElement(structuredClone(words));
  build("newTextElement", { ...words, type: "text" }, () => E.newTextElement(structuredClone(words)), [made.width, made.height]);
  const draw = {
    ...base(), type: "freedraw", simulatePressure: r.next() < 0.5,
    ...clean({ points: maybe(0.8, points), pressures: maybe(0.5, () => [0.5, 0.25]), strokeOptions: maybe(0.5, () => ({ variability: "constant", streamline: 0.2 })) }),
  };
  build("newFreeDrawElement", draw, () => E.newFreeDrawElement(structuredClone(draw)));
  const line = { ...base(), type: "line", ...clean({ points: maybe(0.8, points), polygon: maybe(0.4, () => true) }) };
  build("newLinearElement", line, () => E.newLinearElement(structuredClone(line)));
  const arrow = {
    ...base(), type: "arrow",
    ...clean({
      points: maybe(0.8, points), startArrowhead: maybe(0.5, () => r.pick([null, "arrow", "circle_outline"])),
      endArrowhead: maybe(0.5, () => r.pick([null, "triangle", "cardinality_zero_or_many"])), elbowed: maybe(0.5, () => r.next() < 0.7),
    }),
  } as any;
  if (arrow.elbowed && r.next() < 0.5) arrow.fixedSegments = [{ index: 1, start: [0, 0], end: [10, 0] }];
  build("newArrowElement", arrow, () => E.newArrowElement(structuredClone(arrow)));
  const image = {
    ...base(), type: "image",
    ...clean({
      status: maybe(0.5, () => r.pick(["pending", "saved", "error"])), fileId: maybe(0.5, () => "file1"), scale: maybe(0.5, () => [-1, 1]),
      crop: maybe(0.5, () => ({ x: 1, y: 2, width: 3, height: 4, naturalWidth: 50, naturalHeight: 60.5 })),
    }),
  };
  build("newImageElement", image, () => E.newImageElement(structuredClone(image)));
}

/** Updates of the kinds `ElementUpdate` distinguishes, some of which change nothing. */
const updateFor = (e: any): any => {
  const same = (key: string) => structuredClone(e[key]);
  const all: Record<string, () => unknown> = {
    x: () => r.pick([e.x, num()]), y: () => r.pick([e.y, num()]), width: () => r.pick([e.width, 50]), angle: () => r.pick([e.angle, 1]),
    strokeColor: () => r.pick([e.strokeColor, "#123456"]), groupIds: () => r.pick([same("groupIds"), ["z"]]), frameId: () => r.pick([e.frameId, null, "f9"]),
    roundness: () => r.pick([null, same("roundness"), { type: 1 }]), boundElements: () => r.pick([null, same("boundElements"), [{ id: "q", type: "arrow" }]]),
    link: () => r.pick([e.link, null, "x"]), locked: () => r.pick([e.locked, true]), version: () => 40, versionNonce: () => 41, isDeleted: () => r.pick([false, true]),
    seed: () => r.pick([e.seed, 5]), index: () => r.pick([e.index, "a7"]), customData: () => ({ k: 1 }),
    ...(e.points?.length ? { points: () => r.pick([same("points"), [[3, 3], ...same("points").slice(1)], points()]) } : {}),
    ...(e.type === "image" ? { scale: () => r.pick([same("scale"), [1, -1]]), crop: () => r.pick([null, same("crop")]) } : {}),
    ...(e.type === "text" ? { text: () => r.pick([e.text, "new"]), labelPosition: () => r.pick([e.labelPosition, 0.5]), fontFamily: () => r.pick([e.fontFamily, 3]) } : {}),
    ...(e.type === "freedraw" ? { pressures: () => same("pressures"), strokeOptions: () => same("strokeOptions") } : {}),
    ...(e.type === "arrow" ? { startBinding: () => r.pick([null, { elementId: "b", mode: "orbit", fixedPoint: [0.1, 0.2] }]), endArrowhead: () => r.pick([e.endArrowhead, null, "bar"]) } : {}),
    ...(e.type === "ellipse" ? { arc: () => r.pick([null, same("arc"), { start: 1, sweep: 2 }]) } : {}),
  };
  const keys = Object.keys(all).filter(() => r.next() < 0.14);
  return Object.fromEntries(keys.map((key) => [key, all[key]!()]));
};
const mutated: unknown[] = [];
for (const [i, [name, , , , , result]] of (constructed as any[]).entries()) {
  const e = JSON.parse(result);
  if (e.elbowed || (name === "newElement" && r.next() < 0.5)) continue;
  const update = updateFor(e);
  const force = r.next() < 0.1;
  const one = structuredClone(e);
  common.reseed(9);
  E.mutateElement(one, new Map(), structuredClone(update));
  common.reseed(9);
  const two = E.newElementWith(e, structuredClone(update), force);
  mutated.push([i, json(update), json(one), force, json(two)]);
}

const keyPairs: unknown[] = [];
const attempt = <T>(run: () => T): T | null => {
  try {
    return run();
  } catch {
    return null;
  }
};
const bad = ["", "0", "a", "a00", "A00000000000000000000000000", "A000000000000000000000000001", "zzzzzzzzzzzzzzzzzzzzzzzzzzz", "zzzzzzzzzzzzzzzzzzzzzzzzzzy", "Zz", "a0", "a1", "a1V", "a1-", "b00", "b0", "bzz", "Yzz", "Y00", "é1"];
for (const a of [null, ...bad]) for (const b of [null, ...bad]) keyPairs.push([a, b, 1, attempt(() => fractional.generateNKeysBetween(a, b, 1))]);
let keys = ["a0", "a1"];
for (let i = 0; i < 500; i++) {
  const at = r.pick([0, keys.length, r.int(0, keys.length), Math.min(1, keys.length)]);
  const n = r.pick([1, 1, 2, 3, 7, 40]);
  const low = keys[at - 1] ?? null;
  const high = keys[at] ?? null;
  const made = fractional.generateNKeysBetween(low, high, n);
  keyPairs.push([low, high, n, made]);
  keys = [...keys.slice(0, at), ...made, ...keys.slice(at)];
}

const messy = () => r.pick(["", "a", "a00", "zzz", "invalid", null, undefined, "a0", "a0", "!"]);
const syncs: unknown[] = [];
for (let i = 0; i < 400; i++) {
  const n = r.int(1, 14);
  const valid = fractional.generateNKeysBetween(r.pick([null, "a0", "Zz"]), null, n);
  const mess = r.pick([0, 0.1, 0.3, 0.8]);
  const elements = valid.map((index, j) => ({ id: `e${j}`, version: 1, index: r.next() < mess ? messy() : index }));
  if (r.next() < 0.6) {
    for (let k = r.int(1, 3); k > 0; k--) elements.splice(r.int(0, elements.length - 1), 0, ...elements.splice(r.int(0, elements.length - 1), 1));
  }
  const moved = elements.filter(() => r.next() < 0.3).map((e) => e.id);
  const before = elements.map((e) => [e.id, e.index ?? null]);
  const outcome = (sync: (elements: any[]) => void) => {
    const copy = structuredClone(elements);
    common.reseed(3);
    return attempt(() => (sync(copy), copy.map((e: any) => [e.index, e.version, e.versionNonce ?? 0])));
  };
  syncs.push([before, moved, outcome((c) => E.syncInvalidIndices(c)), outcome((c) => E.syncMovedIndices(c, new Map(moved.map((id) => [id, true]) as any)))]);
}

const sorted: unknown[] = [];
for (let i = 0; i < 40; i++) {
  const elements = Array.from({ length: r.int(1, 20) }, (_, j) => ({ id: `${r.int(0, 9)}-${j}`, index: r.pick(["a0", "a1", "a1V", "Zz", "b00", "a2"]) }));
  sorted.push([elements.map((e) => [e.id, e.index]), E.orderByFractionalIndex([...elements] as any).map((e: any) => e.id)]);
}

/** Scenes with frames, groups, containers and deleted elements. */
const scenes: unknown[] = [];
for (let i = 0; i < 60; i++) {
  const n = r.int(3, 14);
  const ids = Array.from({ length: n }, (_, j) => `n${j}`);
  const elements: any[] = ids.map((id) => {
    const type = r.pick(["rectangle", "rectangle", "text", "arrow", "frame", "magicframe", "ellipse"]);
    const e: any = { id, type, version: r.int(1, 9), versionNonce: r.int(0, 2 ** 31), isDeleted: r.next() < 0.15, locked: r.next() < 0.2, groupIds: [["g1"], ["g2", "g1"], ["g3"], [], []][r.int(0, 4)], frameId: null, boundElements: null, index: null };
    if (type === "text") e.containerId = null;
    return e;
  });
  for (const e of elements) {
    if (e.type === "text" && r.next() < 0.7) {
      const container = r.pick(elements.filter((x) => x.type !== "text").concat(elements[0]));
      e.containerId = container.id;
      if (r.next() < 0.8) (container.boundElements ??= []).push({ id: e.id, type: "text" });
    }
    const frames = elements.filter((x) => x.type.includes("frame") && x !== e);
    if (frames.length && r.next() < 0.5) e.frameId = r.pick(frames).id;
    if (r.next() < 0.2) (e.boundElements ??= []).push({ id: r.pick(ids), type: "arrow" });
  }
  const input = json(elements);
  common.reseed(5);
  const scene = new E.Scene(structuredClone(elements), { skipValidation: true });
  const indices = scene.getElementsIncludingDeleted().map((e: any) => e.index);
  const selected = Object.fromEntries(ids.filter((id) => r.next() < 0.4 && !scene.getElement(id).isDeleted).map((id) => [id, true]));
  const selections = [0, 1, 2, 3].map((bits) =>
    scene.getSelectedElements({ selectedElementIds: selected, includeBoundTextElement: !!(bits & 1), includeElementsInFrames: !!(bits & 2) }).map((e: any) => e.id),
  );
  const live = scene.getNonDeletedElements();
  const lookups = ids.map((id) => {
    const e = scene.getElement(id);
    return [scene.getContainerElement(e)?.id ?? null, E.getBoundTextElement(e, scene.getElementsMapIncludingDeleted())?.id ?? null];
  });
  const at = r.pick([null, r.int(0, n), 0]);
  const added = [{ ...E.newElement({ type: "rectangle", x: 0, y: 0, id: "new1" }) }, { ...E.newElement({ type: "rectangle", x: 0, y: 0, id: "new2" }) }];
  scene.insertElementsAtIndex(added, at);
  const order = E.normalizeElementOrder(elements).map((e: any) => e.id);
  scenes.push({
    input, indices, selected: Object.keys(selected), selections, lookups,
    frames: scene.getNonDeletedFramesLikes().map((e: any) => e.id),
    group: scene.getElementsFromId("g1").map((e: any) => e.id),
    excluded: E.excludeElementsInFramesFromSelection(live).map((e: any) => e.id),
    ignored: elements.map((e) => E.shouldIgnoreElementFromSelection(e)),
    at, inserted: scene.getElementsIncludingDeleted().map((e: any) => [e.id, e.index]),
    order, bound: E.normalizeBoundElementsOrder(elements).map((e: any) => e.id), hash: E.hashElementsVersion(elements), version: E.getSceneVersion(elements),
  });
}
const strings = ["", "a", "hello", "é日本\u{1F600}"].map((s) => [s, E.hashString(s)]);

const defaults = state.getDefaultAppState() as any;
defaults.currentItemRoundness = "round";
const edited = {
  ...defaults, theme: "dark", currentItemEndArrowhead: null, currentItemStartArrowhead: "circle_outline", currentItemFontFamily: "google:Roboto", currentItemOpacity: 42.5,
  activeTool: { type: "eraser", customType: null, locked: true, fromSelection: true, lastActiveTool: { type: "lasso", customType: null } },
  preferredSelectionTool: { type: "lasso", initialized: true }, name: "Drawing \"1\"", openMenu: "canvas", openSidebar: { name: "default", tab: "search" },
  selectedElementIds: { b: true, a: true, 7: true }, previousSelectedElementIds: { b: true }, selectedGroupIds: { g: true }, editingGroupId: "g", scrollX: -12.25, scrollY: 1e-7,
  zoom: { value: 1.1 }, stats: { open: true, panels: 1 }, gridSize: 25, gridModeEnabled: true, viewBackgroundColor: "#f8f9fa", lockedMultiSelections: { z: true, 3: true, 1: true },
  bindMode: "inside", boxSelectionMode: "overlap", inputDevice: "trackpad", currentItemRoundness: "sharp", currentItemArrowType: "elbow", currentItemStrokeWidthKey: "bold",
  colorTopPicks: { elementStroke: ["#000", "#fff"], elementBackground: null, bucketFill: [], stickyNoteStroke: null, stickyNoteBackground: null }, fontTopPicks: [5, "google:Roboto"],
  exportScale: 2, exportFileType: "svg", lastPointerDownWith: "touch", cursorButton: "down", bindingPreference: "disabled",
};
const tools: unknown[] = [];
for (const type of ["selection", "lasso", "arrow", "hand", "eraser", "bucketfill", "stickynote", "autoshape"] as any[]) {
  for (let i = 0; i < 4; i++) {
    const current = { type: "text", customType: null, locked: i % 2 === 0, fromSelection: true, lastActiveTool: i > 1 ? { type: "line", customType: null } : null };
    const data = { type, ...(i === 1 ? { locked: true } : {}), ...(i === 2 ? { fromSelection: true } : {}), ...(i === 3 ? { lastActiveTool: null } : {}) };
    const next = state.updateActiveTool({ activeTool: current } as any, data as any) as any;
    tools.push([type, i, next.type, next.locked, next.fromSelection, next.lastActiveTool?.type ?? null, state.isSelectionLikeTool(type)]);
  }
}
const scales = [[null, null], [1.25, null], [2, 2], [null, 0.5], [1.333, 5], [null, -1], [3, 1.5]].map(([a, b]) => [a, b, state.getExportScales(a!, b ?? undefined)]);
const ratios = [0, 1, 1.25, 1.3333, 0.99, 3.004, 3.01, Infinity].map((dpr) => [Number.isFinite(dpr) ? dpr : null, state.getDeviceExportScale({ devicePixelRatio: dpr } as any)]);

writeFixture("model", "scene", {
  constructed, mutated, keyPairs, syncs, sorted, scenes, strings,
  appState: {
    defaultLocal: pretty(state.clearAppStateForLocalStorage(defaults)), defaultExport: pretty(state.cleanAppStateForExport(defaults)),
    editedLocal: pretty(state.clearAppStateForLocalStorage(edited)), editedExport: pretty(state.cleanAppStateForExport(edited)), tools, scales, ratios,
  },
});
