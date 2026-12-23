import * as common from "@excalidraw/common";
import * as el from "@excalidraw/element";

import { rng } from "./fixture";

const E = el as any;

/** Random elements of every type, and the ways old or damaged documents differ from what upstream writes today. */
export function generator(seed: number) {
  const r = rng(seed);
  const chance = (p: number) => r.next() < p;
  const num = () => r.pick([() => r.int(-500, 500), () => r.range(-500, 500), () => 0, () => r.range(-1, 1) * 10 ** r.int(-9, 5)])();
  const size = () => Math.abs(num());
  const word = () => r.pick(["hello", "a\nb", "tab\there", "quote \" back \\ slash /", "é日本\u{1F600}", "\u2028\u0007", "", "one two three"]);
  const points = (min = 2) => Array.from({ length: r.int(min, 6) }, (_, i) => (i ? [num(), num()] : [0, 0]));

  const element = (type: string, id: string): any => {
    const opts: any = {
      id, type, x: num(), y: num(), width: size(), height: size(), angle: chance(0.3) ? r.range(0, 6.28) : 0,
      strokeColor: r.pick(["#1e1e1e", "#e03131", "transparent"]), backgroundColor: r.pick(["transparent", "#ffec99", "#a5d8ff"]),
      fillStyle: r.pick(["hachure", "cross-hatch", "solid", "zigzag"]), strokeWidth: r.pick([1, 2, 4]), strokeStyle: r.pick(["solid", "dashed", "dotted"]),
      roughness: r.int(0, 2), opacity: r.pick([100, 50, 0]), groupIds: chance(0.3) ? ["g1", "g2"].slice(r.int(0, 1)) : [],
      roundness: r.pick([null, { type: 2 }, { type: 3 }, { type: 3, value: 8.5 }]), link: chance(0.2) ? "https://example.com/?a=\"b\"" : null, locked: chance(0.1),
    };
    if (chance(0.15)) opts.customData = { nested: [1, "two", null, { deep: true, 3: "x", 1: "y" }], empty: {}, none: [] };
    switch (type) {
      case "stickynote": return E.newStickyNoteElement(opts);
      case "embeddable": return E.newEmbeddableElement(opts);
      case "iframe": return E.newIframeElement(opts);
      case "frame": return E.newFrameElement({ ...opts, name: r.pick([undefined, "Frame 1"]) });
      case "magicframe": return E.newMagicFrameElement(opts);
      case "text": return E.newTextElement({ ...opts, text: word(), fontSize: r.pick([16, 20, 28]), fontFamily: r.pick([1, 2, 3, 5, 6, 7, 8, 9]), textAlign: r.pick(["left", "center", "right"]) });
      case "freedraw": {
        const ps = points(1);
        return E.newFreeDrawElement({ ...opts, points: ps, pressures: chance(0.5) ? ps.map(() => r.next()) : [], simulatePressure: chance(0.5) });
      }
      case "line": return { ...E.newLinearElement({ ...opts, points: points(), polygon: chance(0.2) }), startArrowhead: null };
      case "arrow": return E.newArrowElement({
        ...opts, points: points(), startArrowhead: r.pick([null, "arrow", "bar", "circle", "diamond_outline"]), endArrowhead: r.pick([null, "arrow", "triangle", "cardinality_one_or_many"]),
        elbowed: chance(0.25),
      });
      case "image": return E.newImageElement({
        ...opts, status: r.pick(["pending", "saved", "error"]), fileId: r.pick([null, "file1", "file2"]), scale: r.pick([[1, 1], [-1, 1]]),
        crop: chance(0.3) ? { x: 1, y: 2.5, width: 30, height: 40, naturalWidth: 100, naturalHeight: 200 } : null,
      });
      case "ellipse": return E.newElement({ ...opts, arc: chance(0.4) ? { start: r.range(0, 6), sweep: r.range(0.1, 6) } : null });
      default: return E.newElement(opts);
    }
  };

  const types = ["rectangle", "stickynote", "diamond", "ellipse", "embeddable", "iframe", "image", "frame", "magicframe", "text", "line", "arrow", "freedraw"];

  /** A scene whose arrows, labels and frames point at each other the way the editor leaves them. */
  const scene = (n: number): any[] => {
    const elements = Array.from({ length: n }, (_, i) => element(r.pick(types), `e${i}`));
    for (const e of elements) {
      const others = elements.filter((x) => x !== e);
      const frames = others.filter((x) => x.type === "frame" || x.type === "magicframe");
      if (frames.length && chance(0.3)) e.frameId = r.pick(frames).id;
      const holders = others.filter((x) => ["rectangle", "stickynote", "diamond", "ellipse", "arrow"].includes(x.type));
      if (e.type === "text" && holders.length && chance(0.6)) {
        const holder = r.pick(holders);
        if (!(holder.boundElements ?? []).some((b: any) => b.type === "text")) {
          e.containerId = holder.id;
          holder.boundElements = [...(holder.boundElements ?? []), { type: "text", id: e.id }];
        }
      }
      const targets = others.filter((x) => ["rectangle", "diamond", "ellipse", "image", "text"].includes(x.type));
      if (e.type === "arrow" && targets.length) {
        for (const side of ["startBinding", "endBinding"]) {
          if (!chance(0.5)) continue;
          const target = r.pick(targets);
          e[side] = { elementId: target.id, mode: r.pick(["inside", "orbit"]), fixedPoint: [r.range(-0.2, 1.2), r.pick([0.5, r.next()])] };
          if (!(target.boundElements ?? []).some((b: any) => b.id === e.id)) target.boundElements = [...(target.boundElements ?? []), { id: e.id, type: "arrow" }];
        }
      }
      if (e.elbowed && chance(0.5)) e.fixedSegments = [{ index: 2, start: [10, 0], end: [10.5, 20] }];
    }
    E.syncInvalidIndices(elements);
    return elements;
  };

  const junk = () => r.pick<unknown>([null, "", "x", 0, -1, 1e30, 0.5, true, false, [], {}, [1, "a"], { a: 1 }, "50"]);
  /** Drops, reorders, retypes and adds properties. */
  const damage = (e: any, much: number): any => {
    let entries = Object.entries(e).filter(([, v]) => v !== undefined);
    if (chance(0.5)) entries = entries.filter(([key]) => key === "type" || !chance(much));
    if (chance(0.3)) entries.sort(() => r.next() - 0.5);
    entries = entries.map(([key, value]) => (key !== "type" && chance(much / 2) ? [key, junk()] : [key, value]));
    if (chance(0.4)) entries.splice(r.int(0, entries.length), 0, [r.pick(["futureProp", "7", "0", "x-y", "日本"]), junk()]);
    return Object.fromEntries(entries);
  };
  return { ...r, chance, num, size, word, points, element, scene, damage, junk, types };
}

export type Generator = ReturnType<typeof generator>;

export const setup = () => {
  process.env.MODE = "test";
  console.error = () => {};
  const g = globalThis as any;
  g.window ??= g;
  g.window.EXCALIDRAW_EXPORT_SOURCE = "https://excalidraw.com";
  el.setCustomTextMetricsProvider({ getLineWidth: (text: string, font: string) => text.length * parseFloat(font) * 0.55 });
  common.reseed(1);
};
