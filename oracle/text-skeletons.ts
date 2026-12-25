import { rng, writeFixture } from "./fixture";
import { cut, type AnyElement } from "./shape-scene";
import { nudge, withBrowserText } from "./text-metrics";
import { brief, words } from "./text-scene";

const { convertToExcalidrawElements } = await import("@excalidraw/element/transform");
const { reseed } = await import("@excalidraw/common");

type R = ReturnType<typeof rng>;
const SHAPES = ["rectangle", "ellipse", "diamond"] as const;
const maybe = (r: R, chance: number, props: () => AnyElement): AnyElement => (r.next() < chance ? props() : {});

const look = (r: R): AnyElement => ({
  ...maybe(r, 0.3, () => ({ strokeColor: r.pick(["#e03131", "transparent", "#1971c2"]) })),
  ...maybe(r, 0.3, () => ({ backgroundColor: r.pick(["#ffc9c9", "transparent"]) })),
  ...maybe(r, 0.15, () => ({ fillStyle: r.pick(["hachure", "cross-hatch", "zigzag"]), strokeStyle: r.pick(["dashed", "dotted"]), roughness: r.pick([0, 2]) })),
  ...maybe(r, 0.15, () => ({ strokeWidth: r.pick([1, 4]), opacity: r.pick([0, 40]), roundness: r.pick([null, { type: 3 }, { type: 2 }]) })),
  ...maybe(r, 0.1, () => ({ locked: true, link: "https://example.com", customData: { n: [1, { deep: "x" }] }, groupIds: ["g1", "g2"] })),
  ...maybe(r, 0.1, () => ({ seed: r.int(1, 1e6) })),
});
const type = (r: R): AnyElement => ({
  ...maybe(r, 0.4, () => ({ fontSize: r.pick([16, 28, 13.7]) })), ...maybe(r, 0.3, () => ({ fontFamily: r.pick([1, 2, 3, 5, 6, 7, 8]) })),
  ...maybe(r, 0.3, () => ({ textAlign: r.pick(["left", "center", "right"]) })), ...maybe(r, 0.3, () => ({ verticalAlign: r.pick(["top", "middle", "bottom"]) })),
  ...maybe(r, 0.1, () => ({ lineHeight: 1.4 })), ...maybe(r, 0.2, () => ({ strokeColor: r.pick(["#2f9e44", "transparent", ""]) })),
});
const label = (r: R): AnyElement => ({ text: r.next() < 0.05 ? "" : words(r, r.pick([1, 2, 5, 12])), ...type(r), ...maybe(r, 0.1, () => ({ angle: 0.5, opacity: 50, groupIds: ["l"] })) });
const place = (r: R): AnyElement => ({ x: r.next() < 0.05 ? 0 : cut(r.range(-500, 500), 1), y: r.next() < 0.05 ? 0 : cut(r.range(-500, 500), 1) });
const size = (r: R, chance: number): AnyElement => ({ ...maybe(r, chance, () => ({ width: r.pick([0, 40, 120, 251.5]) })), ...maybe(r, chance, () => ({ height: r.pick([0, 30, 90, 180.25]) })) });

const shape = (r: R, id: string): AnyElement => ({
  type: r.pick(SHAPES), id, ...place(r), ...size(r, 0.6), ...look(r), ...maybe(r, 0.5, () => ({ label: label(r) })), ...maybe(r, 0.15, () => ({ angle: cut(r.range(0, 6), 3) })),
});
const text = (r: R, id: string): AnyElement => ({ type: "text", id, ...place(r), text: r.next() < 0.05 ? "a\tb\r\nc" : words(r, r.int(1, 6)), ...type(r), ...look(r), ...maybe(r, 0.1, () => ({ autoResize: false, width: 80, originalText: "other" })) });
const other = (r: R, id: string): AnyElement => {
  const base = { id, ...place(r), ...look(r) };
  switch (r.int(0, 6)) {
    case 0: return { type: "stickynote", ...base, ...size(r, 0.5), ...maybe(r, 0.3, () => ({ baseHeight: 80 })), ...maybe(r, 0.7, () => ({ label: label(r) })) };
    case 1: return { type: "image", fileId: "f1", ...base, ...size(r, 0.5), ...maybe(r, 0.3, () => ({ status: "saved", scale: [-1, 1], crop: { x: 1, y: 2, width: 30, height: 40, naturalWidth: 100, naturalHeight: 90 } })) };
    case 2: return { type: "freedraw", ...base, points: [[0, 0], [10, 12.5], [30, -4]], pressures: [], simulatePressure: r.next() < 0.5, width: 30, height: 16.5, ...maybe(r, 0.3, () => ({ strokeOptions: { variability: "constant", streamline: 0.2 } })) };
    case 3: return { type: r.pick(["iframe", "embeddable"]), ...base, width: 300, height: 200 };
    case 4: return { type: "ellipse", ...base, width: 100, height: 60, arc: { start: 0.5, sweep: 2 }, ...maybe(r, 0.6, () => ({ label: label(r) })) };
    case 5: return { type: "line", ...base, ...size(r, 0.5) };
    default: return { type: "line", ...base, points: [[0, 0], [50, 60], [0, 80], [0, 0]], polygon: r.next() < 0.5 };
  }
};

/** What an arrow's end binds to: something of its own, or an element of the scene, with or without properties of its own. */
const end = (r: R, ids: string[], refuse: boolean): AnyElement | undefined => {
  const kind = r.next();
  if (kind < 0.15) return undefined;
  if (kind < 0.65 && ids.length) return { id: r.pick(ids), ...maybe(r, 0.12, () => ({ width: 160, strokeColor: "#f08c00" })), ...maybe(r, 0.06, place.bind(null, r)) };
  if (kind < 0.8) return { type: "text", text: words(r, r.int(1, 3)), ...type(r), ...maybe(r, 0.2, () => place(r)) };
  if (kind < 0.82) return { id: "nowhere", ...maybe(r, 0.5, () => ({ type: "rectangle" })) };
  if (kind < 0.84 && refuse) return { type: "image" };
  return { type: r.pick(SHAPES), ...maybe(r, 0.3, () => ({ id: `own${r.int(0, 999)}` })), ...size(r, 0.4), ...look(r), ...maybe(r, 0.2, () => place(r)) };
};
const arrow = (r: R, id: string, ids: string[], refuse: boolean): AnyElement => {
  const points = r.next() < 0.5 ? [[0, 0], [cut(r.range(-300, 300), 1), cut(r.range(-300, 300), 1)]] : [[0, 0], [cut(r.range(-150, 150), 1), cut(r.range(-150, 150), 1)], [cut(r.range(-300, 300), 1), cut(r.range(-300, 300), 1)]];
  const elbowed = r.next() < 0.3;
  return {
    type: "arrow", id, ...place(r), ...look(r), ...(r.next() < 0.75 ? { points: elbowed ? [points[0], points.at(-1)] : points } : size(r, 0.6)),
    ...(elbowed ? { elbowed: true, roundness: null } : {}), ...maybe(r, 0.2, () => ({ endArrowhead: r.pick([null, "triangle", "bar"]) })), ...maybe(r, 0.2, () => ({ startArrowhead: r.pick([null, "arrow", "circle"]) })),
    ...maybe(r, 0.4, () => ({ label: { ...label(r), ...maybe(r, 0.4, () => ({ labelPosition: r.pick([0, 0.2, 0.9, 1, 3]) })) } })), start: end(r, ids, refuse), end: end(r, ids, refuse),
  };
};
/** An arrow that runs from one element towards another, as layout engines give them: sometimes a little short of it. */
const between = (r: R, id: string, a: AnyElement, b: AnyElement): AnyElement => {
  const middle = (e: AnyElement) => [e.x + (e.width || 100) / 2, e.y + (e.height || 100) / 2];
  const [ax, ay] = middle(a), [bx, by] = middle(b);
  const from = r.range(0.1, 0.45), to = r.range(0.55, 0.9);
  const x = cut(ax + (bx - ax) * from, 1), y = cut(ay + (by - ay) * from, 1);
  return { ...arrow(r, id, [], false), x, y, points: [[0, 0], [cut(ax + (bx - ax) * to - x, 1), cut(ay + (by - ay) * to - y, 1)]], start: { id: a.id }, end: { id: b.id } };
};

const scene = (r: R, i: number): AnyElement[] => {
  const shapes = Array.from({ length: r.int(1, 4) }, (_, k) => (r.next() < 0.8 ? shape(r, `s${k}`) : text(r, `s${k}`)));
  const more = i % 3 === 0 ? Array.from({ length: r.int(1, 3) }, (_, k) => other(r, `o${k}`)) : [];
  const targets = [...shapes, ...(r.next() < 0.03 ? more : [])];
  const arrows = i % 4 === 3 ? [] : Array.from({ length: r.int(1, 4) }, (_, k) =>
    shapes.length > 1 && r.next() < 0.45 ? between(r, `a${k}`, shapes[0]!, r.pick(shapes.slice(1))) : arrow(r, `a${k}`, targets.map((e) => e.id), i % 10 === 0));
  const all = [...shapes, ...more, ...arrows];
  if (r.next() < 0.4) r.shuffle(all);
  if (r.next() < 0.1) delete r.pick(all).id;
  if (r.next() < 0.05) all.push({ ...shape(r, "s0") });
  if (r.next() < 0.35) {
    const children = all.filter((e) => e.id && r.next() < 0.5).map((e) => e.id);
    if (r.next() < 0.04) children.push("missing");
    all.splice(r.int(0, all.length), 0, { type: r.pick(["frame", "magicframe"]), ...maybe(r, 0.4, () => ({ name: "Frame" })), children, ...maybe(r, 0.2, () => ({ x: 10, y: 20, width: 700, height: 500 })) });
  }
  return all;
};

/** Random seeds are left out: upstream draws them from the numbers it also makes nonces of. */
const known = (e: AnyElement, skeletons: AnyElement[]) => {
  if (!JSON.stringify(skeletons).includes(`"seed":${e.seed}`)) delete e.seed;
  return e;
};

const suite = await withBrowserText(() => {
  const r = rng(424242);
  return Array.from({ length: 300 }, (_, i) => {
    const skeletons = JSON.parse(JSON.stringify(scene(r, i)));
    const regenerateIds = r.next() < 0.6;
    const make = (by: number): AnyElement[] => {
      nudge.by = by;
      reseed(1);
      return convertToExcalidrawElements(structuredClone(skeletons), { regenerateIds });
    };
    try {
      const elements = make(0);
      const versions = (list: AnyElement[]) => list.map((e) => e.version).join();
      const isTied = [-0.001, 0.001].some((by) => versions(make(by)) !== versions(elements));
      return { skeletons, regenerateIds, isTied, elements: elements.map((e) => known(brief(e), skeletons)) };
    } catch (error) {
      return { skeletons, regenerateIds, error: String(error).slice(0, 80) };
    } finally {
      nudge.by = 0;
    }
  });
});
// Upstream can't bind to a diamond without a size and fails; the port makes it.
const complete = suite.filter((s) => !s.error?.includes("no width or height"));
// Whether an arrow at a text moved by a last digit, and counts as changed once more, hangs on the exact width of the text.
const tied = complete.filter((s) => s.isTied);
console.log(tied.length, "tied:", tied.map((s) => complete.indexOf(s)));
const scenes = complete.filter((s) => !s.isTied).map(({ isTied: _, ...s }) => s);
writeFixture("shape", "skeletons", scenes);
const errors = scenes.filter((s) => "error" in s).map((s) => s.error);
console.log(scenes.length, "scenes", errors.length, "refused", [...new Set(errors)]);
