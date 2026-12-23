import { arrayToMap, reseed } from "@excalidraw/common";
import { getElementBounds } from "@excalidraw/element/bounds";
import { syncInvalidIndices } from "@excalidraw/element/fractionalIndex";
import { LinearElementEditor } from "@excalidraw/element/linearElementEditor";
import { Scene } from "@excalidraw/element/Scene";

import type { rng } from "./fixture";
import { written, bind, BINDABLES } from "./arrows-scene";
import { cut, elementMaker, TYPES, type AnyElement, type Type } from "./shape-scene";
import { brief, differences, FAMILIES, words } from "./text-scene";

type Rng = ReturnType<typeof rng>;
type Options = { area?: number; count?: [number, number]; frames?: [number, number]; deleted?: number; upright?: number; types?: readonly Type[]; elbows?: boolean };

export const HANDLES = ["nw", "ne", "sw", "se", "rotation", "n", "s", "w", "e"] as const;
export const isFrame = (e: AnyElement) => e.type === "frame" || e.type === "magicframe";

/** Frames with children, nested groups, labels, bound arrows and deleted elements, close together. */
export function groupScene(r: Rng, { area = 260, count = [3, 11], frames = [0, 2], deleted = 0.06, upright = 0.4, types = TYPES, elbows = true }: Options = {}) {
  const make = elementMaker(r, area);
  const all: AnyElement[] = [];
  const frameIds: string[] = [];
  for (let i = r.int(...frames); i > 0; i--) {
    const frame = make(r.pick(["frame", "magicframe"] as const), {
      width: cut(r.range(80, 420)), height: cut(r.range(80, 420)), isDeleted: r.next() < deleted, groupIds: r.next() < 0.1 ? ["g3"] : [],
    });
    frameIds.push(frame.id);
    all.push(frame);
  }
  for (let i = r.int(...count); i > 0; i--) {
    const type = r.pick(types.filter((t) => t !== "frame" && t !== "magicframe"));
    const e = make(type, {
      groupIds: r.pick([[], [], [], [], ["g1"], ["g2"], ["g1", "g3"], ["g4", "g1", "g3"], ["g2", "g3"]]),
      frameId: frameIds.length && r.next() < 0.5 ? r.pick(frameIds) : null,
      isDeleted: r.next() < deleted, ...(r.next() < upright ? { angle: 0 } : {}),
    });
    if (e.elbowed && !elbows) Object.assign(e, { elbowed: false, fixedSegments: null });
    if (e.points && r.next() < 0.6) {
      const k = r.range(0.1, 0.8);
      e.points = e.points.map(([x, y]: number[]) => [cut(x! * k), cut(y! * k)]);
      e.width = cut(e.width * k);
      e.height = cut(e.height * k);
    }
    all.splice(r.int(0, all.length), 0, e);
    if (["rectangle", "stickynote", "diamond", "ellipse", "arrow"].includes(type) && r.next() < 0.35) {
      const label = make("text", {
        containerId: e.id, frameId: e.frameId, groupIds: e.groupIds, angle: e.type === "arrow" ? 0 : e.angle, width: cut(r.range(20, 90)), height: 25,
        x: cut(e.x + r.range(0, 30)), y: cut(e.y + r.range(0, 30)), isDeleted: e.isDeleted,
      });
      e.boundElements = [{ type: "text", id: label.id }];
      all.splice(r.next() < 0.8 ? all.indexOf(e) + 1 : r.int(0, all.length), 0, label);
    }
  }
  for (const label of all) {
    const arrow = label.containerId && all.find((e) => e.id === label.containerId);
    if (arrow?.type === "arrow") Object.assign(label, LinearElementEditor.getBoundTextElementPosition(arrow, label, arrayToMap(all) as any));
  }
  // Deleting an element unbinds its arrows.
  const targets = all.filter((e) => (BINDABLES as readonly string[]).includes(e.type) && !e.containerId && !e.isDeleted);
  for (const arrow of all) {
    if (arrow.type !== "arrow" || !targets.length) continue;
    for (const end of ["startBinding", "endBinding"] as const) {
      if (r.next() < 0.5) continue;
      bind(arrow, end, r.pick(targets), [cut(r.range(-0.2, 1.2), 3), cut(r.range(-0.2, 1.2), 3)], r.pick(["orbit", "inside"]));
    }
  }
  syncInvalidIndices(all);
  for (const e of all) e.version = 1;
  return all;
}

/** An element for the fixture, with what the arrow suites don't change. */
export const complete = (e: AnyElement): AnyElement => {
  const out = written(e);
  if (e.index) out.index = e.index;
  if (e.type === "image") Object.assign(out, { scale: e.scale, ...(e.crop ? { crop: e.crop } : {}) });
  if (e.type === "stickynote") out.baseHeight = e.baseHeight;
  if (e.type === "text") Object.assign(out, { fontSize: e.fontSize, fontFamily: e.fontFamily, ...(e.autoResize ? {} : { fixedWidth: true }) });
  return JSON.parse(JSON.stringify(out));
};

/** `groupScene` with texts and labels of all kinds, none of it deleted. */
export function textScene(r: Rng, options: Options = {}) {
  const all = groupScene(r, { deleted: 0, ...options });
  for (const e of all) {
    if (e.elbowed && e.points.length > 3 && r.next() < 0.5) {
      const index = r.int(2, e.points.length - 2);
      e.fixedSegments = [{ index, start: e.points[index - 1], end: e.points[index] }];
    }
    if (e.type === "stickynote") {
      Object.assign(e, { baseHeight: r.pick([e.height, cut(e.height * r.range(0.4, 1))]), created: 1 });
    }
    if (e.type !== "text") continue;
    const fontFamily = r.pick(FAMILIES);
    const text = words(r, r.pick([1, 1, 2, 3, 6]), fontFamily === 5);
    Object.assign(e, {
      text, originalText: text, fontFamily, fontSize: r.pick([16, 20, 20, 28, 13.7]), textAlign: r.pick(["left", "center", "right"]),
      verticalAlign: r.pick(["top", "middle", "bottom"]), autoResize: r.next() < 0.6, ...(e.containerId ? {} : { width: cut(r.range(30, 200)), height: cut(r.range(20, 90)) }),
    });
  }
  return all;
}

/**
 * Runs `change` on a scene of these elements, whose bounds are cached as drawing them does, and writes down what it
 * changed. How often an element changed is left out.
 */
export function transformed(elements: AnyElement[], change: (scene: Scene, byId: Map<string, AnyElement>) => readonly AnyElement[] | void) {
  // As the test reads them.
  elements = elements.map((e) => ({ ...structuredClone(e), ...brief(e), index: null }));
  syncInvalidIndices(elements);
  for (const e of elements) Object.assign(e, { version: 1, versionNonce: 0 });
  const before = structuredClone(elements);
  reseed(1);
  const scene = new Scene(elements, { skipValidation: true });
  const map = scene.getNonDeletedElementsMap();
  for (const e of scene.getNonDeletedElements()) getElementBounds(e, map);
  const after = change(scene, new Map(elements.map((e) => [e.id, e]))) ?? scene.getElementsIncludingDeleted();
  return { before: before.map(brief), after: differences(before, after).map(({ version: _, ...e }) => e) };
}

/** Some of the elements, or all the elements of a group. */
export function choose(r: Rng, all: AnyElement[], share = 0.4) {
  const live = all.filter((e) => !e.isDeleted && !e.containerId);
  let chosen = r.next() < 0.3 && live.length ? [r.pick(live)] : live.filter(() => r.next() < share);
  const groups = r.next() < 0.5 ? [...new Set(chosen.flatMap((e) => e.groupIds.slice(-1)))] as string[] : [];
  chosen = live.filter((e) => chosen.includes(e) || e.groupIds.some((g: string) => groups.includes(g)));
  return { ids: chosen.map((e) => e.id as string), groups };
}
export const selecting = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, true as const]));
