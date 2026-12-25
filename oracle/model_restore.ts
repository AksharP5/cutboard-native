import * as common from "@excalidraw/common";
import * as el from "@excalidraw/element";

import { bumpElementVersions, restoreElement, restoreElements, restoreLibraryItems } from "../upstream/excalidraw/packages/excalidraw/data/restore";
import { writeFixture } from "./fixture";
import { generator, setup, type Generator } from "./model_random";

setup();

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Turns an element of today into one an older version, or another program, could have written. */
const age = (g: Generator, source: any, ids: string[]): any => {
  let e = clone(source);
  const rename = (from: string, to: string, value: unknown) => {
    e = Object.fromEntries(Object.entries(e).map(([key, v]) => (key === from ? [to, value] : [key, v])));
  };
  const drop = (...keys: string[]) => keys.forEach((key) => delete e[key]);
  if (g.chance(0.3)) rename("roundness", "strokeSharpness", g.pick(["round", "sharp"]));
  if (g.chance(0.2)) rename("boundElements", "boundElementIds", g.pick([null, [], [g.pick(ids)], [g.pick(ids), "gone"]]));
  if (g.chance(0.3)) drop(...(["frameId", "link", "locked", "index", "updated", "created"] as const).filter(() => g.chance(0.5)));
  if (g.chance(0.1)) drop("version", "versionNonce", "seed", "groupIds", "opacity");
  if (g.chance(0.1)) e.opacity = null;
  if (g.chance(0.1)) e.version = 0;
  if (g.chance(0.1)) e.width = -g.size();
  if (g.chance(0.1)) e.height = -g.size();
  if (g.chance(0.1)) (e.width = 0), (e.height = 0);
  if (g.chance(0.1)) e.frameId = "gone";
  if (g.chance(0.1)) e.boundElements = g.pick<any>([null, [{ id: "gone", type: "arrow" }], [{ id: g.pick(ids), type: "arrow" }, { type: "text", id: g.pick(ids) }, { id: "x", type: "arrow", more: 1 }]]);
  if (g.chance(0.05)) e.isDeleted = true;
  if (g.chance(0.05)) drop("id");
  if (g.chance(0.1)) e.moveMidPointsWithElement = false;
  if (g.chance(0.1)) e.link = "javascript:alert(1)";
  switch (e.type) {
    case "text":
      if (g.chance(0.3)) drop("lineHeight");
      if (g.chance(0.2)) (e.font = g.pick(["20px Virgil", "36px Cascadia", "x Helvetica", "16px", "12.5px Comic Shanns"])), drop("fontSize", "fontFamily");
      if (g.chance(0.2)) e.rawText = "raw";
      if (g.chance(0.2)) drop("originalText", "autoResize", "containerId");
      if (g.chance(0.1)) e.containerId = g.pick(["gone", ...ids]);
      if (g.chance(0.2)) e.labelPosition = g.pick([-1, 0.3, 7, "x"]);
      if (g.chance(0.2)) e.baseFontSize = g.pick([1, 18, 9999, "x"]);
      if (g.chance(0.1)) e.text = "";
      if (g.chance(0.1)) drop("textAlign", "verticalAlign", "fontFamily");
      break;
    case "line":
    case "arrow": {
      if (e.type === "line" && g.chance(0.3)) e.type = "draw";
      if (g.chance(0.3)) e.startArrowhead = g.pick(["dot", "crowfoot_one", "crowfoot_many", "crowfoot_one_or_many", "future"]);
      if (g.chance(0.3)) e.endArrowhead = g.pick(["dot", "crowfoot_one_or_many", "arrow", null]);
      if (g.chance(0.2)) drop("startArrowhead", "endArrowhead");
      if (g.chance(0.2)) drop("startBinding", "endBinding");
      if (g.chance(0.2)) drop("elbowed");
      if (g.chance(0.1)) drop("x", "y");
      if (g.chance(0.2)) e.points = e.points.map(([x, y]: number[]) => [x! + 5, y! - 7.5]);
      if (g.chance(0.1)) e.points = g.pick<unknown>([null, [], [[1, 2]], [[0, 0], [null, 3], "x", [4, 5, 6], [7, 8]], [[0, 0], [90000, 1]]]);
      if (g.chance(0.1)) e.points?.push?.([...(e.points?.[0] ?? [0, 0])]), (e.polygon = true);
      const old = (binding: any) => (g.chance(0.6) ? { elementId: binding.elementId, focus: g.range(-1, 1), gap: g.range(0, 10), ...(g.chance(0.3) ? { fixedPoint: g.pick([null, [0.5, 0.25], [20, -20]]) } : {}) } : { ...binding, gap: 3 });
      for (const side of ["startBinding", "endBinding"]) if (e[side] && g.chance(0.6)) e[side] = old(e[side]);
      if (g.chance(0.05)) e.endBinding = { elementId: "gone", mode: "orbit", fixedPoint: [0.2, 0.3] };
      if (g.chance(0.03)) e.startBinding = { elementId: "", mode: "orbit", fixedPoint: [0.2, 0.3] };
      if (e.elbowed && g.chance(0.4)) e.points = g.pick([[[0, 0], [50, 0], [50, 40], [90, 40], [90, 80]], [[0, 0], [50, 40]]]);
      break;
    }
    case "freedraw":
      if (g.chance(0.3)) drop("strokeOptions", "pressures");
      if (g.chance(0.2)) e.strokeOptions = g.pick<unknown>([null, "x", [], { variability: "wild", streamline: 0.1 }, { streamline: null, variability: "constant", more: 1 }]);
      if (g.chance(0.2)) e.points = [[0, 0], [1, "a"], [2, 2], [3, 3]];
      if (g.chance(0.2)) e.pressures = [0.1, null, 0.3, "x", 0.5, 0.6, 0.7, 0.8];
      break;
    case "stickynote":
      if (g.chance(0.3)) rename("baseHeight", "maxHeight", g.pick([50, 300]));
      if (g.chance(0.2)) drop("baseHeight");
      if (g.chance(0.2)) e.strokeColor = "transparent";
      if (g.chance(0.2)) e.fillStyle = "hachure";
      break;
    case "image":
      if (g.chance(0.3)) drop("status", "scale", "crop");
      if (g.chance(0.1)) drop("fileId");
      break;
    case "ellipse":
      if (g.chance(0.3)) e.arc = g.pick<unknown>([{ start: -9, sweep: 1 }, { sweep: 9, start: 1 }, { start: 0 }, { start: 0, sweep: -1 }, "x"]);
      break;
    default:
      if (g.chance(0.2)) drop("name");
  }
  return e;
};

const plain = { strokeColor: "#000000", backgroundColor: "transparent", fillStyle: "hachure", strokeWidth: 1, strokeStyle: "solid", roughness: 1, opacity: 100, angle: 0, seed: 7, version: 3, versionNonce: 4, isDeleted: false, groupIds: [] };
const bindable = { ...plain, id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 100, strokeSharpness: "sharp", boundElementIds: ["arrow"] };
/** Documents by hand, each about one thing. */
const written: any[][] = [
  [{ type: "rectangle" }, { type: "ellipse" }, { type: "diamond" }, { type: "text" }, { type: "arrow" }, { type: "line" }, { type: "freedraw" }, { type: "image" }, { type: "frame" }, { type: "stickynote" }, { type: "magicframe" }, { type: "iframe" }, { type: "embeddable" }],
  [{ ...plain, id: "s", type: "selection", x: 0, y: 0, width: 1, height: 1 }, { ...plain, id: "f", type: "from-the-future" }, {}],
  [bindable, { ...plain, id: "arrow", type: "arrow", x: 110, y: 50, width: 200, height: 40, points: [[0, 0], [200, 40]], startBinding: { elementId: "box", focus: 0.1, gap: 10 }, endBinding: null, strokeSharpness: "round", lastCommittedPoint: null }],
  [bindable, { ...plain, id: "arrow", type: "arrow", x: 50, y: 50, width: 200, height: 40, points: [[0, 0], [200, 40]], startBinding: { elementId: "box", focus: 0.1, gap: 1 }, endBinding: { elementId: "box", focus: 0.1, gap: 1 } }],
  [bindable, { ...plain, id: "arrow", type: "arrow", elbowed: true, x: 101, y: 50, points: [[0, 0], [100, 0], [100, 50], [200, 50]], startBinding: { elementId: "box", focus: 0.1, gap: 1, fixedPoint: [1.01, 0.5] }, endBinding: { elementId: "gone", focus: 0.1, gap: 1 }, fixedSegments: [], startIsSpecial: false }],
  [bindable, { ...plain, id: "arrow", type: "arrow", elbowed: true, x: 101, y: 50, points: [[0, 0], [2e6, 0]], startBinding: { elementId: "box", mode: "orbit", fixedPoint: [1.01, 0.5] }, endBinding: { elementId: "box", mode: "orbit", fixedPoint: [0.2, 1.01] } }],
  [{ ...plain, id: "arrow", type: "arrow", elbowed: true, x: 10, y: 50, points: [[0, 0], [60, 30]], startBinding: null, endBinding: null }],
  [{ ...plain, id: "t", type: "text", x: 1, y: 2, width: 90, height: 75, text: "a\r\nb\nc", font: "20px Virgil", baseline: 18, textAlign: "left" }, { ...plain, id: "t2", type: "text", x: 1, y: 2, width: 90, height: 0, text: "x", fontSize: 10, fontFamily: 3 }],
  [{ ...plain, id: "c", type: "rectangle", x: 0, y: 0, width: 100, height: 100, angle: 0.5, boundElements: null }, { ...plain, id: "l", type: "text", x: 1, y: 2, width: 50, height: 25, text: "label", containerId: "c", fontSize: 20, fontFamily: 1 }],
  [{ ...plain, id: "l", index: "a1", type: "text", x: 1, y: 2, width: 50, height: 25, text: "label", containerId: null, fontSize: 20, fontFamily: 1 }, { ...plain, id: "m", index: "a2", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }, { ...plain, id: "c", index: "a3", type: "arrow", x: 0, y: 0, points: [[0, 0], [10, 10]], boundElements: [{ type: "text", id: "l" }, { type: "text", id: "l" }, { type: "arrow", id: "gone" }] }, { ...plain, id: "n", index: "a4", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }],
  [{ ...plain, id: "d", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }, { ...plain, id: "d", type: "ellipse", x: 5, y: 0, width: 9, height: 9 }, { ...plain, id: "d", type: "diamond", x: 5, y: 0, width: 9, height: 9 }],
  [{ ...plain, id: "a", index: "a5", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }, { ...plain, id: "b", index: "a1", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }, { ...plain, id: "c", index: "bad", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }, { ...plain, id: "e", index: "a1", type: "rectangle", x: 0, y: 0, width: 9, height: 9 }],
  [{ ...plain, id: "x", type: "rectangle", x: 0, y: 0, width: 9, height: 9, frameId: "gone" }, { ...plain, id: "fr", type: "frame", x: 0, y: 0, width: 90, height: 90 }, { ...plain, id: "y", type: "rectangle", x: 0, y: 0, width: 9, height: 9, frameId: "fr" }],
  [{ ...plain, id: "n", type: "stickynote", x: 0, y: 0, width: 200, height: 260, maxHeight: 180, strokeColor: "transparent", backgroundColor: "transparent", boundElements: [{ type: "text", id: "nt" }] }, { ...plain, id: "nt", type: "text", x: 1, y: 2, width: 50, height: 25, text: "label", originalText: "label", containerId: "n", fontSize: 12, fontFamily: 1, lineHeight: 1.25, strokeColor: "#e03131" }],
  [{ ...plain, id: "old", type: "draw", x: 5, y: 5, width: 10, height: 10, points: [[0, 0], [5, 5], [10, 10]], strokeSharpness: "round", startArrowhead: null, endArrowhead: "dot", polygon: true }, { ...plain, id: "huge", type: "line", x: 5, y: 5, points: [[0, 0], [80000, 1]], strokeStyle: "dotted" }],
  [{ ...plain, id: "p", type: "line", points: [[0, 0], [5, 0], [5, 5], [0, 0]], polygon: true }, { ...plain, id: "q", type: "line", points: [[3, 3], [5, 0]], polygon: true, x: null }, { ...plain, id: "r", type: "line", points: [[3, 3], [5, 0], [5, 5], [3, 3]], x: 1 }],
];

/** Leaves out junk that JavaScript would calculate with ("x" + 1); such ids and numbers fall back to defaults here. */
const interpretable = (e: any) => {
  if (typeof e.id !== "string") delete e.id;
  for (const key of ["x", "y", "width", "height", "angle"]) if (e[key] !== null && typeof e[key] !== "number") delete e[key];
  if (!Number.isInteger(e.version) || e.version < 0 || e.version > 1e9) delete e.version;
  return e;
};

const optionSets = [{}, { repairBindings: true }, { repairBindings: true, deleteInvisibleElements: true }, { repairBindings: true, refreshDimensions: true }, { deleteInvisibleElements: true }];

/** `[elements, existing, options, seed, restored, answers to migrate_binding]`; restored elements answer the rest. */
const cases: unknown[] = [];
let skipped = 0;
const migrated = (restore: () => unknown): any => {
  try {
    return restore();
  } catch {
    return null;
  }
};
const record = (elements: any[], existing: any[], options: object, seed: number) => {
  common.reseed(seed);
  let restored;
  try {
    restored = restoreElements(clone(elements), existing.length ? clone(existing) : null, options);
  } catch {
    skipped++;
    return;
  }
  const migrations: unknown[] = [];
  const targets = common.arrayToMap(elements.map(clone) as any[]);
  const others = common.arrayToMap(existing.map(clone) as any[]);
  for (const e of elements) {
    if (e.type !== "arrow" || e.elbowed) continue;
    for (const side of ["startBinding", "endBinding"]) {
      if (typeof e[side] !== "object" || !e[side] || e[side].mode) continue;
      const answer = migrated(() => restoreElement(clone(e), targets as any, others as any))?.[side];
      if (answer) migrations.push([e.id ?? "", side, answer]);
    }
  }
  cases.push([JSON.stringify(elements), JSON.stringify(existing), options, seed, JSON.stringify(restored), migrations]);
};

written.forEach((elements, i) => optionSets.forEach((options, k) => record(elements, [], options, 100 + i * 10 + k)));
for (let i = 0; i < 115; i++) {
  const g = generator(9000 + i);
  let elements = g.scene(g.int(2, 6));
  const existing = g.chance(0.4) ? clone(elements).filter(() => g.chance(0.7)).map((e: any) => ({ ...e, version: e.version + g.int(0, 4) })) : [];
  const ids = elements.map((e) => e.id);
  if (i % 4 !== 0) elements = elements.map((e) => age(g, e, ids));
  if (i % 4 === 3) elements = elements.map((e) => (e.type === "stickynote" ? e : interpretable(g.damage(e, 0.1))));
  if (g.chance(0.2)) elements.sort(() => g.next() - 0.5);
  if (g.chance(0.15) && elements.length > 1) elements[1].id = elements[0].id;
  record(elements, existing, g.pick(optionSets), i + 1);
}
if (skipped > 25) throw new Error(`upstream refused ${skipped} scenes`);

/** `[elements, local elements, seed, bumped]`. */
const bumps: unknown[] = [];
for (let i = 0; i < 8; i++) {
  const g = generator(300 + i);
  const elements = clone(g.scene(4));
  const local = clone(elements).filter(() => g.chance(0.8)).map((e: any) => ({ ...e, version: Math.max(1, e.version + g.int(-1, 2)), versionNonce: g.chance(0.5) ? e.versionNonce : 5 }));
  common.reseed(i + 1);
  bumps.push([JSON.stringify(elements), JSON.stringify(local), i + 1, JSON.stringify(bumpElementVersions(clone(elements) as any, local as any))]);
}

/** `[file, seed, restored items]`. */
const libraries: unknown[] = [];
for (let i = 0; i < 12; i++) {
  const g = generator(500 + i);
  const items: any[] = Array.from({ length: g.int(1, 3) }, (_, k) => {
    const elements = clone(g.scene(g.int(1, 3))).map((e: any) => (g.chance(0.5) ? age(g, e, ["e0"]) : e)).filter((e: any) => e.type !== "arrow");
    if (i % 3 === 0) return elements;
    const item: any = { id: `i${k}`, status: "published", elements, created: 5, name: "N" };
    for (const key of ["id", "status", "created", "name"]) if (g.chance(0.3)) delete item[key];
    return item;
  });
  if (i === 4) items.push({ id: "none", status: "published", elements: [], created: 1 }, { id: "deleted", status: "published", elements: [{ type: "rectangle", isDeleted: true }], created: 1 });
  common.reseed(i + 1);
  Date.now = () => 1;
  const file = i % 3 === 0 ? { type: "excalidrawlib", version: 1, library: items } : { type: "excalidrawlib", version: 2, libraryItems: items };
  libraries.push([JSON.stringify(file), i + 1, JSON.stringify(restoreLibraryItems(clone(items), "unpublished"))]);
}

writeFixture("model", "restore", { cases, bumps, libraries });
console.log(`${cases.length} scenes, ${skipped} refused by upstream`);
