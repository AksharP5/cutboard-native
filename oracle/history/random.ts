import { TestDocument, type Action, type Changes } from "./document";
import * as el from "@excalidraw/element";
import { rng } from "../fixture";
import { cut, elementMaker, TYPES, type AnyElement, type Type } from "../shape-scene";

const E = el as any;
const CONTAINERS = ["rectangle", "ellipse", "diamond", "stickynote"] as const;
const BINDABLE = new Set(["rectangle", "ellipse", "diamond", "stickynote", "image", "iframe", "embeddable", "frame", "magicframe"]);

/** One random editing session: the user's edits, edits from outside, and undo and redo in between. */
export function randomSession(seed: number) {
  const r = rng(seed);
  const make = elementMaker(r, 300);
  const doc = new TestDocument(seed % 3 === 0);
  const chance = (p: number) => r.next() < p;
  const some = <T>(items: T[], most: number) => {
    const left = [...items];
    const out: T[] = [];
    for (let n = r.int(1, most); n > 0 && left.length; n--) out.push(...left.splice(r.int(0, left.length - 1), 1));
    return out;
  };
  const live = () => doc.elements.filter((e) => !e.isDeleted);
  const chosen = (most = 3) => some(live(), most).map((e) => e.id as string);

  const create = (): AnyElement[] => {
    const element = (type: Type, props: Changes = {}) => {
      const e = make(type, props);
      if (type === "image" && chance(0.8)) e.fileId = `file${r.int(1, 3)}`;
      if (type === "text") e.baseFontSize = null;
      if (type === "text" && !("text" in props)) e.text = e.originalText = r.pick(["label", "two words", "", " "]);
      if (type === "freedraw") {
        e.points = e.points.slice(0, 4);
        e.pressures = e.pressures.slice(0, 4);
      }
      if (chance(0.1)) e.customData = r.pick([{ tag: 1 }, { list: [1, 2] }, { of: { a: null } }]);
      return e;
    };
    const kind = r.int(0, 5);
    if (kind === 0) {
      const container = element(r.pick([...CONTAINERS, "arrow"] as Type[]));
      const text = element("text", { containerId: container.id, text: "a label", originalText: "a label", textAlign: "center", verticalAlign: "middle", angle: 0 });
      container.boundElements = [{ id: text.id, type: "text" }];
      return [container, text];
    }
    if (kind === 1) {
      const [a, b] = [element("rectangle"), element(r.pick(["ellipse", "diamond", "text", "image"] as Type[]))];
      const arrow = element("arrow", {
        startBinding: { elementId: a.id, fixedPoint: [cut(r.next()), 1.05], mode: "orbit" },
        endBinding: { elementId: b.id, fixedPoint: [-0.05, cut(r.next())], mode: r.pick(["orbit", "inside"]) },
      });
      a.boundElements = [{ id: arrow.id, type: "arrow" }];
      b.boundElements = [{ id: arrow.id, type: "arrow" }];
      return [a, b, arrow];
    }
    if (kind === 2) {
      const frame = element("frame");
      return [element("rectangle", { frameId: frame.id }), frame];
    }
    return Array.from({ length: r.int(1, 2) }, () => element(r.pick(TYPES)));
  };

  /** Changes to one element, as any tool of the editor might make them. */
  const change = (e: AnyElement): Changes => {
    const options: (() => Changes)[] = [
      () => ({ x: cut(e.x + r.range(-90, 90)), y: cut(e.y + r.range(-90, 90)) }),
      () => ({ x: cut(e.x + r.range(-90, 90)), y: cut(e.y + r.range(-90, 90)) }),
      () => ({ strokeColor: r.pick(["#1e1e1e", "#e03131", "#2f9e44"]) }),
      () => ({ backgroundColor: r.pick(["transparent", "#ffc9c9"]), opacity: r.pick([100, 40]) }),
      () => ({ angle: cut(r.range(0, 6), 3) }),
      () => ({ locked: !e.locked }),
      () => ({ link: r.pick([null, "https://a.b"]) }),
      () => ({ customData: r.pick([{ tag: 2 }, { list: [1, 2] }]) }),
      () => ({ groupIds: r.pick([[], ["g1"], ["g1", "g2"], ["g3"]]) }),
      () => ({ roundness: r.pick([null, { type: 3 }, { type: 3, value: 12 }]) }),
    ];
    if (e.type === "text") {
      const text = r.pick(["label", "", "more words", "  "]);
      options.push(() => ({ text, originalText: text }), () => ({ text, originalText: text }), () => ({ fontSize: r.pick([20, 28]) }));
    }
    if (e.points) {
      const points = [[0, 0], ...Array.from({ length: r.int(1, 3) }, () => [cut(r.range(-150, 150)), cut(r.range(-150, 150))])];
      if (e.type !== "freedraw" && !e.elbowed) options.push(() => ({ points }), () => ({ points }));
    } else if (e.type !== "text") {
      options.push(() => ({ width: cut(r.range(20, 200)), height: cut(r.range(20, 200)) }));
    }
    if (e.type === "image") options.push(() => ({ status: "saved", fileId: `file${r.int(1, 3)}` }));
    return r.pick(options)();
  };

  /** Ties elements together or cuts them loose, not always on both sides. */
  const rebind = (list: AnyElement[], set: (e: AnyElement, updates: Changes) => void) => {
    const now = list.filter((e) => !e.isDeleted);
    const containers = now.filter((e) => (CONTAINERS as readonly string[]).includes(e.type) || e.type === "arrow");
    const container = r.pick(containers);
    const text = r.pick(now.filter((e) => e.type === "text"));
    const arrow = r.pick(now.filter((e) => e.type === "arrow" && !e.elbowed));
    const target = r.pick(now.filter((e) => BINDABLE.has(e.type)));
    if (chance(0.5) && container && text) {
      set(text, { containerId: chance(0.15) ? null : container.id });
      if (chance(0.8)) set(container, { boundElements: [...(container.boundElements ?? []).filter((b: any) => chance(0.5)), { id: text.id, type: "text" }] });
    } else if (arrow && target) {
      const side = r.pick(["startBinding", "endBinding"]);
      set(arrow, { [side]: chance(0.2) ? null : { elementId: target.id, fixedPoint: [cut(r.next()), cut(r.next())], mode: "orbit" } });
      if (chance(0.8)) set(target, { boundElements: [...(target.boundElements ?? []).filter((b: any) => b.id !== arrow.id), { id: arrow.id, type: "arrow" }] });
    } else if (now.length > 1) {
      const frame = now.find((e) => e.type === "frame");
      if (frame) set(now[0], { frameId: now[0].frameId || now[0] === frame ? null : frame.id });
    }
  };

  const shuffle = (list: AnyElement[]) => {
    const moved = new Set(some(list, 2).map((e) => e.id));
    const rest = list.filter((e) => !moved.has(e.id));
    rest.splice(r.int(0, rest.length), 0, ...list.filter((e) => moved.has(e.id)));
    return rest;
  };

  const changeState = () => {
    const ids = chosen(3);
    const line = r.pick(live().filter((e) => e.type === "line" || e.type === "arrow"));
    r.pick([
      () => doc.select(...ids),
      () => doc.select(...ids),
      () => doc.select(),
      () => (doc.state = { ...doc.state, selectedGroupIds: r.pick([{}, { g1: true }, { g1: true, g2: true }]) }),
      () => (doc.state = { ...doc.state, editingGroupId: r.pick([null, "g1", "g2", "g3"]) }),
      () => (doc.state = { ...doc.state, viewBackgroundColor: r.pick(["#ffffff", "#f8f9fa"]) }),
      () => (doc.state = { ...doc.state, name: r.pick([null, "drawing"]) }),
      () => (doc.state = { ...doc.state, croppingElementId: ids[0] ?? null }),
      () => (doc.state = { ...doc.state, activeLockedId: ids[0] ?? null, lockedMultiSelections: r.pick([{}, { g1: true }]) }),
      () => doc.editLine(line?.id ?? null, chance(0.5)),
    ])();
  };

  const edit = () => {
    const kind = r.next();
    if (kind < 0.22 || live().length < 2) {
      const added = create();
      doc.replace([...doc.elements, ...added]);
      if (chance(0.6)) doc.select(...added.map((e) => e.id));
    } else if (kind < 0.55) {
      for (const id of chosen()) doc.mutate(id, change(doc.get(id)));
    } else if (kind < 0.68) {
      for (const id of chosen(2)) doc.mutate(id, { isDeleted: true });
      if (chance(0.7)) doc.select();
    } else if (kind < 0.76) {
      rebind(doc.elements, (e, updates) => doc.mutate(e.id, updates));
    } else if (kind < 0.84) {
      const next = shuffle(doc.elements);
      E.syncMovedIndices(next, new Map(next.map((e) => [e.id, e])));
      doc.replace(next);
    } else {
      changeState();
    }
  };

  const editFromOutside = (action: Action) => {
    const kind = r.next();
    let next = doc.elements.map((e) => e);
    const set = (e: AnyElement, updates: Changes) => {
      const i = next.findIndex((x) => x.id === e.id);
      if (i >= 0) next[i] = E.newElementWith(next[i], updates);
    };
    if (kind < 0.25 || !next.length) next.push(...create());
    else if (kind < 0.55) for (const e of some(next, 3)) set(e, change(e));
    else if (kind < 0.7) for (const e of some(next, 2)) set(e, { isDeleted: !e.isDeleted });
    else if (kind < 0.8) rebind(next, set);
    else if (kind < 0.88) next = E.syncMovedIndices(next = shuffle(next).map((e) => ({ ...e })), new Map(next.map((e) => [e.id, e])));
    else if (kind < 0.93) {
      const gone = new Set(some(next, 1).map((e) => e.id));
      next = next.filter((e) => !gone.has(e.id));
    } else return doc.update(action, undefined, { viewBackgroundColor: r.pick(["#ffffff", "#fff9db"]), name: r.pick([null, "outside"]) });
    doc.update(action, next, chance(0.2) ? { viewBackgroundColor: r.pick(["#ffffff", "#fff9db"]) } : {});
  };

  const action = (): Action => {
    const p = r.next();
    return p < 0.74 ? "IMMEDIATELY" : p < 0.9 ? "EVENTUALLY" : "NEVER";
  };
  const steps = r.int(10, 18);
  while (doc.steps.length < steps) {
    const p = r.next();
    if (doc.steps.length < 3 || p < 0.42) {
      edit();
      doc.commit(doc.steps.length < 2 ? "IMMEDIATELY" : action());
    } else if (p < 0.5) {
      changeState();
      doc.commit("IMMEDIATELY");
    } else if (p < 0.64) {
      editFromOutside(r.pick(["NEVER", "NEVER", "NEVER", "IMMEDIATELY", "EVENTUALLY"] as Action[]));
    } else if (p < 0.85) doc.undo();
    else doc.redo();
  }
  doc.applySquashed();
  return doc;
}
