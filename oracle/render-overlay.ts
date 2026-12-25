/** Scenes with something selected, dragged, bound or searched for, for `render-pixels.ts`. */
import { arrayToMap } from "@excalidraw/common";
import { getAllMidpoints } from "@excalidraw/element";

import { rng } from "./fixture";
import { sceneMaker } from "./render-scene";

type Maker = ReturnType<typeof sceneMaker>;
type Case = { name: string; scene: { elements: any[]; files: any }; view: Record<string, unknown> };

const PLAIN = { angle: 0, opacity: 100, link: null, roughness: 0, frameId: null, groupIds: [] };

const QUICK = { text: "Quick fox", originalText: "Quick fox", fontSize: 20 };

export function overlayCases(width: number, height: number): Case[] {
  const cases: Case[] = [];
  const add = (name: string, seed: number, build: (m: Maker) => Record<string, unknown>, view: Record<string, unknown> = {}) => {
    const m = sceneMaker(rng(seed), { opacity: false, links: false, area: 200 });
    const overlay = build(m);
    cases.push({ name: `overlay: ${name}`, scene: { elements: m.elements, files: m.files }, view: { ...view, overlay } });
  };
  const box = (m: Maker, x: number, y: number, props: Record<string, unknown> = {}, type: "rectangle" | "ellipse" | "diamond" = "rectangle") =>
    m.shape(type, { ...PLAIN, x, y, width: 100, height: 70, backgroundColor: "transparent", ...props });

  add("one box", 1, (m) => ({ selected: [box(m, -40, -30, { angle: 0.4 }).id] }));
  add("one box dark, zoomed", 1, (m) => ({ selected: [box(m, -40, -30).id] }), { zoom: 1.7, theme: "dark", dpr: 2 });
  add("several", 2, (m) => ({ selected: [box(m, -140, -80).id, box(m, 20, 0, { angle: 1 }).id, m.shape("freedraw", { ...PLAIN, x: 0, y: -80 }).id] }));
  add("frame and box", 2, (m) => ({
    selected: [box(m, -120, -80).id, m.frame({ ...PLAIN, x: -40, y: -60, width: 150, height: 120 }).id],
  }), { theme: "dark" });
  add("locked", 3, (m) => ({ selected: [box(m, -40, -30, { locked: true }).id] }));
  add("several locked", 3, (m) => ({ selected: [box(m, -140, -80, { locked: true }).id, box(m, 20, 0).id] }));
  add("rotating several", 3, (m) => ({ rotating: true, selected: [box(m, -140, -80).id, box(m, 20, 0).id] }));
  add("groups", 4, (m) => {
    const ids = [
      box(m, -140, -80, { groupIds: ["a"] }), box(m, -20, -80, { groupIds: ["a"] }), box(m, -140, 20, { groupIds: ["b"] }),
      box(m, 0, 30, { groupIds: ["b"], angle: 0.7 }), box(m, 80, -30),
    ].map((e) => e.id);
    return { selected: ids, groups: ["a", "b"] };
  });
  add("in a group", 4, (m) => {
    const inside = box(m, -140, -80, { groupIds: ["a"] });
    box(m, 0, 0, { groupIds: ["a"] });
    return { selected: [inside.id], editingGroup: "a" };
  }, { theme: "dark" });
  add("image", 5, (m) => ({ selected: [m.image({ ...PLAIN, x: -60, y: -50, width: 130, height: 90, angle: 0.2 }).id] }));
  const cropped = (m: Maker) => m.image({
    ...PLAIN, x: -30, y: -30, width: 80, height: 60, angle: 0.2, scale: [1, 1], roundness: null, fileId: "file0",
    crop: { x: 20, y: 10, width: 60, height: 45, naturalWidth: 120, naturalHeight: 90 },
  });
  add("cropping", 5, (m) => {
    const e = cropped(m);
    return { selected: [e.id], cropping: e.id };
  });
  add("dragging the crop", 5, (m) => {
    const e = cropped(m);
    return { selected: [e.id], cropping: e.id, isCropping: true };
  }, { theme: "dark" });
  add("selection box", 6, (m) => {
    box(m, -40, -30);
    return { marquee: { x: -90.3, y: -70.2, width: 170, height: 95 } };
  });
  add("selection box dark", 6, (m) => {
    box(m, -40, -30);
    return { marquee: { x: 90, y: 70, width: -170, height: -95 } };
  }, { theme: "dark", zoom: 1.3 });
  const points = [[0, 0], [70, 40], [120, -30], [150, 60]];
  const line = (m: Maker, props: Record<string, unknown> = {}) =>
    m.shape("line", { ...PLAIN, x: -80, y: -20, width: 150, height: 90, points, backgroundColor: "transparent", polygon: false, ...props });
  add("line", 7, (m) => {
    const e = line(m, { angle: 0.3 });
    return { selected: [e.id], line: { id: e.id, hover: 1 } };
  });
  add("line editor", 7, (m) => {
    const e = line(m, { roundness: { type: 2 } });
    return { selected: [e.id], line: { id: e.id, editing: true, points: [1, 3], hover: 2 } };
  });
  add("polygon editor", 7, (m) => {
    const e = line(m, { points: [[0, 0], [90, 40], [30, 90], [0, 0]], polygon: true, width: 90, height: 90, roundness: null });
    return { selected: [e.id], line: { id: e.id, editing: true, points: [0] } };
  }, { theme: "dark" });
  add("hidden points", 7, (m) => {
    const e = line(m, { points: [[0, 0], [0.5, 0.5], [90, 40]], roundness: null });
    return { selected: [e.id], line: { id: e.id, editing: true, points: [1] } };
  });
  add("two point arrow", 8, (m) => {
    const e = m.shape("arrow", { ...PLAIN, x: -90, y: -40, width: 170, height: 80, points: [[0, 0], [170, 80]] });
    return { selected: [e.id], line: { id: e.id, midPoint: [-5, 0] } };
  });
  add("turned arrow with a label", 8, (m) => {
    const e = m.labelled("arrow", { ...PLAIN, x: -60, y: -60, width: 130, height: 90, angle: 0.7, elbowed: false, roundness: null, points: [[0, 0], [0, 90], [130, 90]] });
    return { selected: [e.id, box(m, 60, -90).id] };
  });
  add("elbow arrow", 8, (m) => {
    const e = m.shape("arrow", {
      ...PLAIN, x: -90, y: -40, width: 170, height: 80, elbowed: true, roundness: null, points: [[0, 0], [80, 0], [80, 80], [170, 80]],
      fixedSegments: [{ index: 2, start: [80, 0], end: [80, 80] }], startIsSpecial: false, endIsSpecial: false,
    });
    return { selected: [e.id], line: { id: e.id, hover: 0 } };
  });
  add("bound arrow", 9, (m) => {
    const from = box(m, -140, -80, { width: 120, height: 90 });
    const to = box(m, 40, 10, { width: 110, height: 90, angle: 0.3 }, "ellipse");
    const arrow = m.shape("arrow", {
      ...PLAIN, x: -15, y: -30, width: 70, height: 60, points: [[0, 0], [70, 60]], elbowed: false,
      startBinding: { elementId: from.id, fixedPoint: [0.3, 0.4], mode: "orbit" }, endBinding: { elementId: to.id, fixedPoint: [0.6, 0.55], mode: "orbit" },
    });
    from.boundElements = [{ id: arrow.id, type: "arrow" }];
    to.boundElements = [{ id: arrow.id, type: "arrow" }];
    return { selected: [arrow.id], line: { id: arrow.id, focus: "end" } };
  });
  const bindable = ["rectangle", "ellipse", "diamond"] as const;
  for (const [i, type] of bindable.entries()) {
    add(`binding ${type}`, 10, (m) => {
      const e = box(m, -60, -50, { width: 130, height: 90, angle: 0.3, strokeWidth: [1, 2, 8][i], roundness: i === 1 ? null : { type: 3 } }, type);
      return { binding: { id: e.id }, pointer: [80, -30] };
    }, { theme: i === 1 ? "dark" : "light" });
    add(`elbow binding ${type}`, 10, (m) => {
      const e = box(m, -60, -50, { width: 130, height: 90, roundness: i === 1 ? null : { type: 3 } }, type);
      const middle = getAllMidpoints(e as any, arrayToMap(m.elements) as any)[1];
      return { binding: { id: e.id, midPoint: middle }, elbow: true, pointer: [0, 0] };
    }, { zoom: 1.4, theme: i === 2 ? "dark" : "light" });
    add(`resting on ${type}`, 10, (m) => {
      const e = box(m, -60, -50, { width: 130, height: 90, angle: 0.2, strokeWidth: 2 }, type);
      return { binding: { id: e.id }, countdown: 260, pointer: [0, 0] };
    }, { theme: i === 1 ? "dark" : "light" });
  }
  add("binding a frame", 11, (m) => ({ binding: { id: m.frame({ ...PLAIN, x: -80, y: -60, width: 170, height: 120 }).id }, pointer: [-90, 0] }));
  add("binding in a frame", 11, (m) => {
    const frame = m.frame({ ...PLAIN, x: -80, y: -60, width: 170, height: 120 });
    return { binding: { id: box(m, 30, -20, { frameId: frame.id }).id, inside: true } };
  });
  add("arc", 12, (m) => {
    const e = box(m, -70, -60, { width: 150, height: 110, angle: 0.3, arc: { start: 0.5, sweep: 3.9 }, roundness: null }, "ellipse");
    return { selected: [e.id], swept: e.id };
  });
  add("thin arc", 12, (m) => {
    const e = box(m, -70, -60, { width: 150, height: 110, arc: { start: 0.5, sweep: 0.3 }, roundness: null }, "ellipse");
    return { selected: [e.id], swept: e.id, unit: "degrees" };
  }, { theme: "dark" });
  add("highlights", 13, (m) => {
    const frame = m.frame({ ...PLAIN, x: -130, y: -90, width: 170, height: 120 });
    const ids = [box(m, -140, 40, { groupIds: ["a"] }), box(m, -10, 40, { groupIds: ["a"] }), box(m, 60, -80, { angle: 0.5 })].map((e) => e.id);
    return { frame: frame.id, highlighted: ids };
  });
  add("locked menu", 13, (m) => ({ locked: box(m, -60, -40, { locked: true }).id }), { theme: "dark" });
  const text = (m: Maker, props: Record<string, unknown> = {}) => m.add(m.text({ ...PLAIN, x: -50, y: -30, fontFamily: 5, ...props }));
  add("wrapped text", 14, (m) => ({ selected: [text(m, { autoResize: false, angle: 0.2, width: 120, height: 60, ...QUICK }).id] }));
  add("typing", 14, (m) => {
    const e = text(m, { autoResize: false, width: 120, height: 60, ...QUICK });
    return { selected: [], editingText: e.id };
  });
  add("text tool on text", 14, (m) => ({ textHover: { kind: "text", id: text(m).id } }));
  add("text tool on a box", 14, (m) => ({ textHover: { kind: "container", id: box(m, -50, -40).id }, pointer: [0, 0] }));
  add("text tool on an arrow", 14, (m) => ({
    textHover: { kind: "end", id: m.shape("arrow", { ...PLAIN, x: -90, y: -40, width: 170, height: 80, points: [[0, 0], [170, 80]] }).id },
  }));
  add("search", 15, (m) => ({
    matches: [
      { id: text(m, { angle: 0.2 }).id, focus: true, lines: [{ offsetX: 5, offsetY: 3, width: 40, height: 22, showOnCanvas: true }] },
      { id: text(m, { y: 40 }).id, focus: false, lines: [
        { offsetX: 0, offsetY: 0, width: 30, height: 22, showOnCanvas: true }, { offsetX: 50, offsetY: 0, width: 30, height: 22, showOnCanvas: false },
      ] },
    ],
  }));
  const snapLines = [
    { type: "points", points: [[-100, -60], [20, -60], [110, -60]] }, { type: "pointer", direction: "vertical", points: [[30, 10], [30, 90]] },
    { type: "gap", direction: "horizontal", points: [[-90, 40], [-20, 40]] }, { type: "gap", direction: "vertical", points: [[80, -40], [80, 30]] },
  ];
  add("snapping", 16, () => ({ snapLines }));
  add("snapping in zen mode", 16, () => ({ snapLines, zen: true }), { theme: "dark", zoom: 1.5 });
  add("scrollbars", 17, (m) => {
    box(m, -900, 40);
    box(m, 300, 700);
    return {};
  });
  return cases.map((c) => ({ ...c, view: { scrollX: width / 2, scrollY: height / 2, ...scaled(c.view, width, height) } }));
}

/** Keeps the origin in the middle at every zoom. */
function scaled(view: Record<string, unknown>, width: number, height: number) {
  const zoom = Number(view.zoom ?? 1);
  return { ...view, scrollX: width / 2 / zoom, scrollY: height / 2 / zoom };
}
