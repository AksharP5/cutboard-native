import { viewportCoordsToSceneCoords } from "@excalidraw/common";
import { embeddableURLValidator, resolveElementRenderState, Scene } from "@excalidraw/element";
import App from "@excalidraw/excalidraw/components/App";
import { pointFrom, pointRotateRads } from "@excalidraw/math";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { silence } from "./arrows-scene";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";

// `App.renderEmbeddables` itself, called with the few fields of the app that it reads.
silence();
const r = rng(77003);
Object.defineProperty(globalThis, "location", { value: { origin: "https://excalidraw.com" }, configurable: true });

const LINKS = [
  "https://www.youtube.com/watch?v=gkGMXY0wekg&t=30", "https://vimeo.com/123456789", "https://drive.google.com/file/d/1AbC-_9/view", "https://www.figma.com/file/LKQ/Sample",
  "https://x.com/excalidraw/status/1689926134580060160", "https://gist.github.com/user/abc", "https://www.reddit.com/r/a/comments/b/c/", "https://val.town/v/a.b",
  "https://excalidraw.com/", "https://example.com/not-allowed", "", null, "https://stackblitz.com/edit/a?b=\"c\"&d=<e>",
];
const GENERATIONS = [
  { status: "done", html: "<p>Done & \"quoted\"</p><script>let a = '</div>';</script>" }, { status: "pending" }, { status: "error", code: "ERR_GENERATION_INTERRUPTED" },
  { status: "error", message: "Too many <b>words</b>", code: "ERR_OAI" }, { status: "error" }, { status: "done", html: "" }, null, undefined,
];

type Props = Record<string, any>;
const nodes = (node: unknown, out: { type: unknown; props: Props }[] = []) => {
  if (Array.isArray(node)) node.forEach((child) => nodes(child, out));
  else if (isValidElement<Props>(node)) {
    out.push({ type: node.type, props: node.props });
    nodes(node.props.children, out);
  }
  return out;
};
const numbers = (text: string) => [...text.matchAll(/-?\d+(?:\.\d+)?(?:e[-+]\d+)?/g)].map((m) => Number(m[0]));

const cases = [];
for (let n = 0; n < 160; n++) {
  const make = elementMaker(r, 900);
  const elements: AnyElement[] = [];
  const frame = r.next() < 0.4 ? make("frame", { opacity: r.pick([100, 50]) }) : null;
  for (let k = r.int(1, 5); k > 0; k--) {
    const type = r.pick(["embeddable", "embeddable", "iframe", "rectangle"] as const);
    const props: Props = { opacity: r.pick([100, 100, 40, 0]), isDeleted: r.next() < 0.1, frameId: frame && r.next() < 0.5 ? frame.id : null };
    if (type === "embeddable") props.link = r.pick(LINKS);
    if (type === "iframe") {
      const generationData = r.pick(GENERATIONS);
      if (generationData !== undefined) props.customData = { generationData };
    }
    elements.push(make(type, props));
  }
  if (frame) elements.push(frame);
  const scene = new Scene(elements, { skipValidation: true });
  const live = scene.getNonDeletedElements() as AnyElement[];
  const state: AnyElement = {
    ...getDefaultAppState(), width: 1200, height: 800, offsetLeft: r.pick([0, 12]), offsetTop: 0, theme: r.pick(["light", "dark"]),
    scrollX: cut(r.range(-900, 1500)), scrollY: cut(r.range(-700, 1100)), zoom: { value: r.pick([1, 0.1, 0.5, 0.75, 1.5, 3.3, 4, 12, cut(r.range(0.1, 30), 3)]) },
    openDialog: r.next() < 0.1 ? { name: "elementLinkSelector", sourceElementId: "x" } : null,
  };
  const active = r.pick([null, "hover", "active"]);
  const target = r.pick(live.length ? live : [null]);
  if (active && target) state.activeEmbeddable = { element: target, state: active };
  const erased = new Set<string>(live.filter(() => r.next() < 0.15).map((e) => e.id));
  const seen = new Set<string>(live.filter(() => r.next() < 0.4).map((e) => e.id));
  const host = {
    state, scene, props: {}, initializedEmbeds: new Set(seen), magicGenerations: new Map(), cacheEmbeddableRef() {},
    embedsValidationStatus: new Map(live.filter((e) => e.type === "embeddable").map((e) => [e.id, embeddableURLValidator(e.link, undefined)])),
    remoteTransforms: { overlayRef: () => undefined },
    getElementRenderState: (e: AnyElement) => resolveElementRenderState(e, scene.getNonDeletedElementsMap(), { elementsPendingErasure: erased, pendingFlowchartNodes: null }),
  };
  const tree = (App.prototype as any).renderEmbeddables.call(host) as { props: { children: unknown } };
  const pages = (tree.props.children as any[]).map((container) => {
    if (!container) return null;
    const all = nodes(container);
    const by = (name: string) => all.find((node) => String(node.props.className ?? "").split(" ").includes(name));
    const iframe = all.find((node) => node.type === "iframe")!.props;
    const inner = by("excalidraw__embeddable-container__inner")!.props.style;
    const outer = by("excalidraw__embeddable__outer")!.props.style;
    const content = by("excalidraw__embeddable__content")!.props.style;
    const { srcDoc, src, sandbox, scrolling, referrerPolicy, title, allow, allowFullScreen } = iframe;
    const { style, className } = container.props;
    const hint = by("excalidraw__embeddable-hint"), generating = by("excalidraw__embeddable__generating");
    return {
      visible: style.display === "block",
      container: [...numbers(style.transform), style.opacity, ...numbers(style["--embeddable-radius"])],
      inner: [inner.width, inner.height, inner.transform].flatMap(numbers), active: inner.pointerEvents === "all",
      outer: numbers(outer.padding), content: [content.width, content.height, content.transform].flatMap(numbers),
      hovered: className.includes("is-hovered"), hint: hint ? hint.props.children : null, generating: generating ? renderToStaticMarkup(generating.props.children) : null,
      src: src ?? null, srcDoc: srcDoc ?? null, sandbox, attributes: { scrolling, referrerPolicy, title, allow, allowFullScreen },
    };
  });
  const { scrollX, scrollY, zoom, width, height, offsetLeft, offsetTop, theme, openDialog } = state;
  cases.push({
    elements: elements.map(({ updated: _, seed: _s, version: _v, versionNonce: _n, index: _i, ...e }) => ({ ...e, updated: 1, seed: 1, version: 1, versionNonce: 1 })), view: [scrollX, scrollY, zoom.value, width, height, offsetLeft, offsetTop], dark: theme === "dark", linking: !!openDialog,
    active: active && target ? [target.id, active] : null, erased: [...erased], seen: [...seen], kept: [...host.initializedEmbeds], pages,
  });
}

// A point of the window as a page sees it, in pixels of its element.
const points = [];
for (let n = 0; n < 200; n++) {
  const e = elementMaker(r, 600)("embeddable");
  const state = { zoom: { value: cut(r.range(0.1, 8), 3) }, scrollX: cut(r.range(-500, 500)), scrollY: cut(r.range(-500, 500)), offsetLeft: 0, offsetTop: 0 } as any;
  const at = { clientX: cut(r.range(0, 1200)), clientY: cut(r.range(0, 800)) };
  const scene = viewportCoordsToSceneCoords(at, state);
  const [x, y] = pointRotateRads(pointFrom(scene.x, scene.y), pointFrom(e.x + e.width / 2, e.y + e.height / 2), -e.angle as any);
  points.push([e.x, e.y, e.width, e.height, e.angle, state.scrollX, state.scrollY, state.zoom.value, at.clientX, at.clientY, x - e.x, y - e.y]);
}

writeFixture("web", "embeds", { cases, points });
process.exit(0);
