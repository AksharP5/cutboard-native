import { reseed } from "@excalidraw/common";
import { Scene } from "@excalidraw/element/Scene";

import type { rng } from "./fixture";
import { cut, elementMaker, type AnyElement, type Type } from "./shape-scene";

// Upstream's tests run like this: ids count up, the clock stands still, and widths come from the custom provider.
process.env.MODE = "test";
console.error = () => {};
console.warn = () => {};

export type Rng = ReturnType<typeof rng>;

/** What `model.Element` starts with; left out of fixtures. */
const DEFAULTS: Record<string, unknown> = {
  x: 0, y: 0, width: 0, height: 0, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2,
  strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: 1, version: 1, versionNonce: 0,
  isDeleted: false, boundElements: null, updated: 1, created: null, link: null, locked: false, arc: null, fileId: null, status: "pending", scale: [1, 1],
  crop: null, name: null, text: "", originalText: "", fontSize: 20, fontFamily: 5, baseFontSize: null, textAlign: "left", verticalAlign: "top",
  containerId: null, autoResize: true, lineHeight: 1.25, labelPosition: null, startBinding: null, endBinding: null, startArrowhead: null,
  endArrowhead: null, polygon: false, elbowed: false, startIsSpecial: null, endIsSpecial: null, fixedSegments: null, pressures: [],
  strokeOptions: { variability: "variable", streamline: 0.5 },
};
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Ten digits are enough for the 1e-9 that tests compare at. */
export const round = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : String(x));
const rounded = (value: unknown): unknown =>
  typeof value === "number" ? round(value)
    : Array.isArray(value) ? value.map(rounded)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rounded(v)]))
    : value;

/** An element without what a missing property means anyway. */
export const brief = (e: AnyElement): AnyElement =>
  rounded(Object.fromEntries(Object.entries(e).filter(([key, value]) => value !== undefined && !(key in DEFAULTS && same(DEFAULTS[key], value)))));

/** Which properties of the elements are different now, new elements in full. */
export const differences = (before: AnyElement[], after: readonly AnyElement[]) => {
  const old = new Map(before.map((e) => [e.id, e]));
  return after.flatMap((e) => {
    const was = old.get(e.id);
    if (!was) return [brief(e)];
    const keys = Object.keys(e).filter((key) => !same(was[key], e[key]) && !(e[key] == null && was[key] == null));
    return keys.length ? [{ id: e.id, ...Object.fromEntries(keys.map((key) => [key, rounded(e[key])])) }] : [];
  });
};

/** Runs `change` on a scene of these elements and writes down what they were and what it changed about them. */
export function changed(elements: AnyElement[], change: (scene: Scene, byId: Map<string, AnyElement>) => unknown) {
  elements = structuredClone(elements);
  elements.forEach((e, i) => (e.index = `a${i}`));
  const before = structuredClone(elements);
  reseed(1);
  const scene = new Scene(elements, { skipValidation: true });
  const result = change(scene, new Map(elements.map((e) => [e.id, e])));
  return { before: before.map(brief), after: differences(before, scene.getElementsIncludingDeleted()), result: result === undefined ? null : result };
}

/** Everything that has no part in text layout as it is by default. */
const plain = (e: AnyElement): AnyElement => Object.assign(e, {
  backgroundColor: "transparent", fillStyle: "solid", strokeStyle: "solid", strokeWidth: 2, versionNonce: 0, seed: e.type === "arrow" ? e.seed % 100 : 1,
  ...(e.type === "arrow" ? {} : { roughness: 1, roundness: null }),
});

const WORDS = "the quick brown fox jumps over a lazy dog Excalidraw containers grow; labels wrap! supercalifragilisticexpialidocious 漢字かな交じり文 naïve 1,234.5 (well-known) e.g. https://example.com/path A B".split(" ");
/** Which box Chromium draws for a character no font has is its own affair, so only Excalifont, with its fallback, gets CJK. */
export const words = (r: Rng, count: number, cjk = false) =>
  Array.from({ length: count }, () => r.pick(WORDS)).map((w) => (cjk || w < "\u3000" ? w : "plain")).join(" ").replaceAll(" ", () => (r.next() < 0.1 ? "\n" : r.next() < 0.06 ? "  " : " "));

const ALIGN = ["left", "center", "right"] as const;
const VALIGN = ["top", "middle", "bottom"] as const;
export const FAMILIES = [5, 5, 1, 2, 3, 6, 7, 8, 9] as const;

/** A text whose size is out of date on purpose: re-measuring it always changes it, however finely widths agree. */
export const staleText = (r: Rng, make: ReturnType<typeof elementMaker>, props: AnyElement = {}) => {
  const fontFamily = r.pick(FAMILIES);
  const text = words(r, r.pick([1, 1, 2, 3, 5, 9, 16]), fontFamily === 5);
  return plain(make("text", {
    text, originalText: text, width: cut(r.range(5, 300)), height: cut(r.range(5, 200)), fontSize: r.pick([16, 20, 20, 28, 36, 13.7]),
    fontFamily, lineHeight: r.pick([1.25, 1.25, 1.15, 1.35]), textAlign: r.pick(ALIGN), verticalAlign: r.pick(VALIGN), ...props,
  }));
};

export const CONTAINERS = ["rectangle", "stickynote", "diamond", "ellipse", "arrow"] as const satisfies readonly Type[];

/** A container of this type, half the time turned, and its label. Ellipses are often wedges. */
export const labelled = (r: Rng, make: ReturnType<typeof elementMaker>, type: Type, text: AnyElement = {}) => {
  const props: AnyElement = type === "ellipse" ? { arc: r.next() < 0.5 ? null : { start: cut(r.range(0, 6.28), 4), sweep: cut(r.range(0.05, 6.2), 4) } } : {};
  if (type === "stickynote") Object.assign(props, { width: cut(r.range(60, 320)), height: cut(r.range(60, 320)), created: 1 });
  if (type === "arrow") Object.assign(props, { fixedSegments: null, angle: 0 });
  const container = plain(make(type, props));
  if (type === "stickynote") container.baseHeight = r.pick([container.height, cut(container.height * r.range(0.4, 1)), 0]);
  const label = staleText(r, make, { containerId: container.id, angle: type === "arrow" || container.arc ? 0 : container.angle, ...text });
  if (type === "arrow" && r.next() < 0.5) label.labelPosition = cut(r.next(), 3);
  if (type === "stickynote") {
    label.baseFontSize = r.pick([null, label.fontSize, 28, 44, 64.5, 12, 600]);
    label.fontSize = r.pick([label.fontSize, 16, 24, 41]);
  }
  container.boundElements = [...(r.next() < 0.2 ? [{ type: "arrow", id: "gone" }] : []), { type: "text", id: label.id }];
  return { container, label };
};
