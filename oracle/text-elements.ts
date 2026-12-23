import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";
import { withBrowserText } from "./text-metrics";
import { CONTAINERS, FAMILIES, brief, changed, differences, labelled, round, staleText, words } from "./text-scene";

const { bind, fixedPoint } = await import("./arrows-scene");
// That module runs upstream as in production; new elements here count up as in its tests.
process.env.MODE = "test";
delete process.env.PROD;
const T = await import("@excalidraw/element/textElement");
const N = await import("@excalidraw/element/newElement");
const S = await import("@excalidraw/element/stickyNote");
const { reseed } = await import("@excalidraw/common");
const { hashElementsVersion, hashString } = await import("@excalidraw/element/sceneElements");
const { arrayToMap } = await import("@excalidraw/common");

const HANDLES = ["n", "s", "e", "w", "nw", "ne", "sw", "se"] as const;

const suites = await withBrowserText(() => {
  const r = rng(880001);
  const make = () => elementMaker(r, 300);
  const many = <X>(count: number, one: (i: number) => X) => Array.from({ length: count }, (_, i) => one(i));

  const places = many(400, (i) => {
    const { container, label } = labelled(r, make(), CONTAINERS[i % 5]!);
    if (r.next() < 0.04) container.width = container.height = 0;
    const at = T.computeBoundTextPosition(container, label, new Map());
    const coords = T.getContainerCoords(container);
    const center = T.getContainerCenter(container, new Map());
    return {
      container: brief(container), label: brief(label),
      out: [
        at.x, at.y, coords.x, coords.y, center.x, center.y, T.getBoundTextMaxWidth(container, label), T.getBoundTextMaxWidth(container, null),
        T.getBoundTextMaxHeight(container, label), T.getBoundTextAngle(container), T.computeContainerDimensionForBoundText(label.height, container.type),
      ].map(round),
    };
  });

  const redraws = many(320, (i) => {
    const m = make();
    const free = i % 6 === 5;
    const { container, label } = labelled(r, m, CONTAINERS[i % 5]!, r.next() < 0.1 ? { autoResize: false } : {});
    if (free) Object.assign(label, { containerId: null, autoResize: r.next() < 0.5, angle: r.pick([0, 1.3]) });
    return {
      free,
      ...changed([container, label], (scene, by) => {
        T.redrawTextBoundingBox(by.get(label.id), free ? null : by.get(container.id), scene);
      }),
    };
  });

  const resizes = many(320, (i) => {
    const { container, label } = labelled(r, make(), CONTAINERS[i % 5]!);
    if (r.next() < 0.05) label.text = "";
    const handle = r.pick([...HANDLES, null]);
    const flags = [r.next() < 0.2, r.next() < 0.3, r.next() < 0.2] as const;
    return {
      handle, flags,
      ...changed([label, container], (scene, by) => T.handleBindTextResize(by.get(container.id), scene, handle ?? false, ...flags)),
    };
  });

  const angles = many(60, (i) => {
    const { container, label } = labelled(r, make(), CONTAINERS[i % 5]!, { angle: 0.5 });
    return changed([container, label], (scene, by) => T.updateBoundTextAngle(by.get(container.id), by.get(label.id), scene));
  });

  const layouts = many(260, () => {
    const { container, label } = labelled(r, make(), "stickynote");
    const opts: AnyElement = {};
    if (r.next() < 0.3) opts.originalText = r.pick(["", "  \n ", words(r, 4), words(r, 30)]);
    if (r.next() < 0.3) opts.baseHeight = r.pick([10, 80, 250, 500]);
    if (r.next() < 0.3) opts.baseFontSize = r.pick([1, 15, 16, 17, 40, 100, 1e20, -4]);
    opts.anchor = r.pick(["top", "bottom", "center"]);
    const layout = S.getStickyNoteLayout(container, r.next() < 0.1 ? null : label, opts);
    const { x, y, width, height, baseHeight } = layout.container;
    const t = layout.text;
    return {
      container: brief(container), label: t && brief(label), opts,
      out: [x, y, width, height, baseHeight, ...(t ? [t.fontSize, t.baseFontSize!, t.width, t.height, t.x, t.y, t.angle] : [])].map(round), text: t?.text ?? null,
    };
  });

  const intents = many(160, () => {
    const { container, label } = labelled(r, make(), "stickynote");
    const original = structuredClone(container);
    Object.assign(container, { width: cut(r.range(60, 400)), height: cut(r.range(60, 400)) });
    const withLabel = r.next() < 0.8;
    if (!withLabel) original.boundElements = null;
    const handle = r.pick(HANDLES);
    const flags = [r.next() < 0.4, r.next() < 0.3, r.next() < 0.15] as const;
    const i = S.getStickyNoteResizeIntent(container, arrayToMap([original, label]), handle, { proportional: flags[0], fromCenter: flags[1], flip: flags[2] });
    return {
      container: brief(container), original: brief(original), label: withLabel ? brief(label) : null, handle, flags,
      out: [i.baseHeight, i.baseFontSize].map((x) => (x === undefined ? null : round(x))), anchor: i.anchor ?? "top",
    };
  });

  // Several notes, some of whose properties are changed as an action would.
  const relayouts = many(110, () => {
    const m = make();
    const pairs = many(r.int(1, 3), () => labelled(r, m, "stickynote", { strokeColor: r.pick(["#1e1e1e", "#e03131", "transparent"]) }));
    const elements = [...pairs.flatMap((p) => [p.container, p.label]), m("rectangle")];
    if (r.next() < 0.1) elements[1].isDeleted = true;
    if (r.next() < 0.2) elements[0].boundElements = null;
    const edits = many(r.int(0, 3), () => {
      const e = r.pick(elements);
      const update: AnyElement = r.pick([
        { strokeColor: r.pick(["#2f9e44", "transparent", "#1971c2"]) }, { backgroundColor: "#ffc9c9" }, { x: 5 }, { angle: 0 },
        ...(e.type === "stickynote" ? [{ width: 140 }, { baseHeight: 100 }] : []),
        ...(e.type === "text" ? [{ textAlign: "right" }, { baseFontSize: 50 }, { originalText: "changed text here" }, { fontFamily: 2 }] : []),
      ]);
      return { id: e.id, update };
    });
    const withBefore = r.next() < 0.7;
    const affected = [...new Set([...edits.map((e) => e.id), ...(r.next() < 0.3 ? [r.pick(elements).id] : [])])];
    const next = elements.map((e) => Object.assign(structuredClone(e), ...edits.filter((x) => x.id === e.id).map((x) => x.update)));
    reseed(1);
    const inked = S.syncStickyNoteInk(next, arrayToMap(elements));
    reseed(1);
    const laid = S.relayoutStickyNotes(next, new Set(affected), withBefore ? { prevElementsMap: arrayToMap(elements) } : undefined);
    return { before: elements.map(brief), edits, affected, withBefore, ink: differences(next, inked), laid: differences(next, laid) };
  });

  const colors = many(120, () => {
    const type = r.pick(["stickynote", "rectangle"] as const);
    const { container, label } = labelled(r, make(), type);
    container.strokeColor = r.pick(["#e03131", "transparent"]);
    const elements = arrayToMap([container, label]);
    const color = r.pick(["transparent", "#ff000000", "#a5d8ff", ""]);
    const property = r.pick(["strokeColor", "backgroundColor"] as const);
    const target = r.pick([container, label]);
    return {
      elements: [brief(container), brief(label)], i: target === container ? 0 : 1, property, color,
      target: S.getColorTargetElement(target, property, elements) === container ? 0 : 1,
      update: S.getColorUpdate(target, property, color, elements), size: S.getBaseFontSizeUpdate(label, 700, elements),
    };
  });
  const minSizes = [1, 16, 20, 28, 100, 900, NaN].flatMap((fontSize) => FAMILIES.map((fontFamily) => {
    const { width, height } = S.getStickyNoteMinSize({ fontSize, fontFamily });
    return [round(fontSize), fontFamily, width, height];
  }));

  const news = many(160, () => {
    const text = r.pick(["", "one\ttwo\r\nthree\rfour", words(r, 3), words(r, 7)]);
    const opts: AnyElement = {
      type: "text", x: cut(r.range(-300, 300)), y: cut(r.range(-300, 300)), text, ...(r.next() < 0.7 ? { fontFamily: r.pick(FAMILIES) } : {}),
      ...(r.next() < 0.7 ? { fontSize: r.pick([16, 20, 36, 13.7]) } : {}), ...(r.next() < 0.3 ? { lineHeight: 1.4 } : {}),
      ...(r.next() < 0.6 ? { textAlign: r.pick(["left", "center", "right"]) } : {}), ...(r.next() < 0.6 ? { verticalAlign: r.pick(["top", "middle", "bottom"]) } : {}),
      ...(r.next() < 0.3 ? { containerId: "box", originalText: "other", autoResize: false, angle: 1 } : {}),
    };
    reseed(1);
    return { opts, out: brief(N.newTextElement(opts as never)) };
  });

  const refreshes = many(320, (i) => {
    const m = make();
    const bound = i % 4 === 0;
    const pair = labelled(r, m, CONTAINERS[i % 5]!);
    const text = bound ? pair.label : staleText(r, m, { autoResize: r.next() < 0.7, ...(r.next() < 0.6 ? {} : { angle: 0 }) });
    if (r.next() < 0.02) text.isDeleted = true;
    const content = r.next() < 0.3 ? text.text : words(r, r.int(1, 14));
    const maxWidth = r.next() < 0.5 ? r.pick([40, 120, 300, 800]) : undefined;
    const out = N.refreshTextDimensions(text, bound ? pair.container : null, arrayToMap([pair.container, text]), content, maxWidth);
    return {
      text: brief(text), container: brief(pair.container), bound, content, maxWidth: maxWidth ?? null,
      out: out ? { text: out.text, box: [out.x, out.y, out.width, out.height].map(round), fixed: "autoResize" in out } : null,
    };
  });

  const papers = many(260, () => {
    const note = make()("stickynote", {
      roundness: r.pick([null, { type: 3 }]), roughness: r.pick([0, 1, 2, 2, 2.4]), ...(r.next() < 0.05 ? { width: 0, height: 0 } : {}),
    });
    const flat = (shadow: boolean) => S.getStickyNotePathCommands(note, { shadow }).map((c) =>
      [c.type === "move" ? 0 : c.type === "line" ? 1 : 2, ...("control" in c ? [c.control.x, c.control.y] : []), c.point.x, c.point.y].map(round));
    return { note: brief(note), paper: flat(false), shadow: flat(true) };
  });
  process.env.TZ = "America/New_York";
  const offsets: number[][] = [];
  const offset = (at: number) => -new Date(at).getTimezoneOffset() * 60;
  for (let at = -2e12, last = NaN; at < 2.4e12; at += 3_600_000) {
    if (offset(at) !== last) offsets.push([at, (last = offset(at))]);
  }
  const footers = many(400, (i) => {
    const created = i % 9 === 0 ? r.pick([null, NaN, 9e15, -9e15, 8.64e15 - 864e5]) : Math.floor(r.range(-2e12, 2.4e12));
    const now = Math.floor(r.range(1.5e12, 2e12));
    const near = created !== null && Math.abs(created) < 1e13 && r.next() < 0.3 ? created + r.int(0, 2e10) : now;
    const size = { width: r.pick([60, 75, 100, 111, 112, 250]), height: r.pick([60, 75, 250]) };
    const footer = S.getStickyNoteFooter({ created, ...size } as never, near);
    return {
      created: created === null || Number.isFinite(created) ? created : String(created), now: near, ...size,
      out: footer && [footer.text, footer.x, footer.y], long: S.getStickyNoteDateLabel(created, { now: near }),
    };
  });

  const bound = many(120, (i) => {
    const m = make();
    const { container, label } = labelled(r, m, "stickynote");
    const arrows = many(r.int(1, 3), () => {
      const pair = labelled(r, m, "arrow");
      if (r.next() < 0.4) pair.container.boundElements = null;
      const mode = r.pick(["orbit", "orbit", "inside"]);
      bind(pair.container, r.pick(["startBinding", "endBinding"] as const), container, fixedPoint(r, mode), mode);
      return pair;
    });
    const along = i % 3 === 0 ? arrows[0]!.container.id : null;
    return {
      along,
      ...changed([container, label, ...arrows.flatMap((p) => (p.container.boundElements ? [p.container, p.label] : [p.container]))], (scene, by) => {
        if (along === null) T.redrawTextBoundingBox(by.get(label.id), by.get(container.id), scene);
        else S.updateStickyNoteLayout(by.get(container.id), scene, { baseHeight: 150, anchor: "bottom", bindings: { simultaneouslyUpdated: [by.get(along)] } });
      }),
    };
  });

  const hashes = many(20, (i) => {
    const nonces = many(i, () => r.int(0, 2 ** 31 - 1));
    const text = words(r, i) + "\u{1F600}";
    return { nonces, elements: hashElementsVersion(nonces.map((versionNonce) => ({ versionNonce })) as never), text, hash: hashString(text) };
  });
  return {
    text_layout: { places, redraws, resizes, angles, news, refreshes, hashes },
    sticky_notes: { layouts, intents, relayouts, colors, minSizes, papers, offsets, footers, bound },
  };
});
for (const [name, suite] of Object.entries(suites)) writeFixture("shape", name, suite);
