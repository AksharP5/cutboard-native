import { bind, fixedPoint, sceneOf, shapes, silence, stateOf, written } from "./arrows-scene";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, type AnyElement } from "./shape-scene";

const Flow = await import("@excalidraw/element/flowchart");
const Tips = await import("@excalidraw/element/arrowEndpointText");
const { getTextAnchorRatios } = await import("@excalidraw/element/newElement");
silence();

const r = rng(Number(process.env.SEED ?? 20261227));
const seen: Record<string, number> = {};
const count = (name: string) => (seen[name] = (seen[name] ?? 0) + 1);
const DIRECTIONS = ["up", "right", "down", "left"] as const;
const NODES = ["rectangle", "stickynote", "diamond", "ellipse"] as const;
const FILLS = ["hachure", "cross-hatch", "solid", "zigzag"];
const HEADS = [null, "arrow", "arrow", "triangle"];

/** What a new node or arrow takes from the start node. */
const looks = (e: AnyElement, at: Map<string, number>) => [
  e.type, e.strokeColor, e.backgroundColor, e.strokeStyle, e.endArrowhead ?? "", e.startArrowhead ?? "",
  [FILLS.indexOf(e.fillStyle), e.strokeWidth, e.roughness, e.opacity, e.roundness?.type ?? -1, e.roundness?.value ?? -1, e.baseHeight ?? -1, e.elbowed ? 1 : 0, e.frameId ? at.get(e.frameId) ?? -2 : -1].map(short),
];

const charts: unknown[] = [];
for (let n = 0; n < 90; n++) {
  const make = elementMaker(r, 600);
  const straight = r.next() < 0.7;
  const like = make(r.pick(NODES), { angle: 0 });
  const sizes = r.next() < 0.6 ? { width: like.width, height: like.height } : {};
  const nodes: AnyElement[] = [];
  const cols = r.int(1, 3);
  for (let k = r.int(1, 7); k > 0; k--) {
    const place = r.next() < 0.7 ? { x: cut(like.x + (nodes.length % cols) * (like.width + 100)), y: cut(like.y + Math.floor(nodes.length / cols) * (like.height + r.pick([100, 100, 40]))) } : {};
    nodes.push(make(r.pick(NODES), {
      ...sizes, ...place, ...(straight ? { angle: 0 } : {}), strokeColor: r.pick(["#1e1e1e", "#e03131"]), fillStyle: r.pick(["hachure", "cross-hatch", "solid"]), opacity: r.pick([100, 60]),
    }));
    const e = nodes.at(-1)!;
    if (e.type === "stickynote") e.baseHeight = cut(e.height * r.pick([1, 0.5]));
  }
  const elements: AnyElement[] = [...nodes];
  if (r.next() < 0.3) elements.push(...shapes(r, 1, 600, make));
  for (let k = r.int(0, nodes.length + 1); k > 0; k--) {
    const arrow = make("arrow", { points: [[0, 0], [50, 50]], width: 50, height: 50, elbowed: false, roundness: null, angle: 0 });
    for (const end of ["startBinding", "endBinding"] as const) if (r.next() < 0.95) bind(arrow, end, r.pick(elements.filter((e) => e.type !== "arrow")), fixedPoint(r, "orbit"), "orbit");
    if (r.next() < 0.06) arrow.isDeleted = true;
    elements.push(arrow);
  }
  if (nodes.length > 3 && r.next() < 0.2) nodes[2]!.isDeleted = true;
  const first = nodes[0]!;
  let frame: AnyElement = null;
  if (r.next() < 0.45) {
    const far = r.pick([80, 260, 700]);
    frame = make(r.next() < 0.85 ? "frame" : "magicframe", { x: cut(first.x - far), y: cut(first.y - far), width: cut(first.width + far * 2), height: cut(first.height + far * r.pick([1, 2])) });
    elements.push(frame);
    first.frameId = frame.id;
  }
  const { scene } = sceneOf(elements);
  const before = scene.getElementsIncludingDeleted().map((e: AnyElement) => ({ ...written(e), index: e.index }));
  const styles = elements.map((e) => [e.strokeColor, FILLS.indexOf(e.fillStyle), e.opacity, e.baseHeight ?? 0]);
  const state = { zoom: { value: r.pick([0.5, 1, 1, 3]) }, currentItemEndArrowhead: r.pick(HEADS) } as AnyElement;
  const creator = new Flow.FlowChartCreator();
  const navigator = new Flow.FlowChartNavigator();
  const all = () => scene.getElementsIncludingDeleted() as unknown as AnyElement[];
  const map = () => scene.getNonDeletedElementsMap();
  let start = first;
  const steps: unknown[] = [];

  const press = (direction: (typeof DIRECTIONS)[number]) => {
    const at = all().findIndex((e) => e.id === start.id);
    try {
      creator.createNodes(start as AnyElement, state, direction, scene);
    } catch (error) {
      // Upstream only accepts plain frames here, and stops with the nodes already pending.
      count(`threw ${String(error).slice(0, 60)}`);
    }
    count(`create ${direction}`);
    const pending = (creator.pendingNodes ?? []) as AnyElement[];
    const places = new Map([...all(), ...pending].map((e, i) => [e.id as string, i]));
    steps.push(["create", [at, direction], pending.map((e) => [looks(e, places), stateOf(e, places)]), stateOf(start, places)]);
  };
  const commit = () => {
    const pending = (creator.pendingNodes ?? []) as AnyElement[];
    creator.clear();
    if (!pending.length) return;
    scene.replaceAllElements([...all(), ...pending] as AnyElement);
    const places = new Map(all().map((e, i) => [e.id as string, i]));
    steps.push(["commit", [], null, all().slice(-pending.length).map((e) => stateOf(e, places))]);
    count("commit");
    start = r.next() < 0.6 ? pending[0] : r.next() < 0.5 ? pending.at(-2) : first;
  };
  const look = () => {
    const places = new Map(all().map((e, i) => [e.id as string, i]));
    const answers = all().map((e) => [Flow.isNodeInFlowchart(e as AnyElement, map()) ? 1 : 0, ...DIRECTIONS.map((d) => {
      const id = e.isDeleted ? null : navigator.exploreByDirection(e as AnyElement, map(), d);
      count(id ? "navigate" : "nowhere");
      return id ? places.get(id)! : -1;
    })]);
    steps.push(["look", [], answers.flat(), null]);
  };

  look();
  for (let k = r.int(1, 3); k > 0; k--) {
    let direction = r.pick(DIRECTIONS);
    for (let j = r.int(1, 5); j > 0; j--) {
      press(direction);
      if (r.next() < 0.12) direction = r.pick(DIRECTIONS);
    }
    commit();
    if (r.next() < 0.6) look();
  }
  charts.push({ zoom: state.zoom.value, head: state.currentItemEndArrowhead, elements: before, styles, steps });
}
writeFixture("shape", "flowchart", { charts });

const tips: unknown[] = [];
for (let n = 0; n < 160; n++) {
  const make = elementMaker(r, 300);
  const list = shapes(r, r.int(1, 2), 300, make);
  const text = make("text", { textAlign: r.pick(["left", "center", "right"]), verticalAlign: r.pick(["top", "middle", "bottom"]) });
  list.push(text);
  const arrows: AnyElement[] = [];
  for (let k = r.int(1, 4); k > 0; k--) {
    const arrow = make("arrow", { ...(r.next() < 0.1 ? { locked: true } : {}), ...(r.next() < 0.1 ? { isDeleted: true } : {}) });
    if (r.next() < 0.1) arrow.points[1] = arrow.points[0];
    if (r.next() < 0.2) Object.assign(arrow, { points: [[0, 0], ...[r.pick([[50, 50], [-50, 50], [50, -50], [-50, -50], [0, 80], [0, -80]])]], width: 50, height: 50, angle: 0, elbowed: false });
    for (const end of ["startBinding", "endBinding"] as const) if (r.next() < 0.3) bind(arrow, end, r.next() < 0.5 ? text : r.pick(list), fixedPoint(r, "orbit"), "orbit");
    // The text may list an arrow that isn't bound to it.
    if (r.next() < 0.15) text.boundElements = [...(text.boundElements ?? []), { id: arrow.id, type: "arrow" }];
    arrows.push(arrow);
  }
  if (arrows.length > 1 && r.next() < 0.4) Object.assign(arrows[1]!, { x: arrows[0]!.x, y: arrows[0]!.y });
  const elements = [...list, ...arrows];
  const { scene } = sceneOf(elements);
  const map = scene.getNonDeletedElementsMap();
  const live = scene.getNonDeletedElements();
  const at = new Map(elements.map((e, i) => [e.id as string, i]));
  const before = elements.map((e) => written(e));
  const probes: unknown[] = [];
  const { LinearElementEditor: L } = await import("@excalidraw/element/linearElementEditor");
  for (let k = 0; k < 10; k++) {
    const p = L.getPointAtIndexGlobalCoordinates(r.pick(arrows) as AnyElement, r.pick([0, -1]), map) as number[];
    const zoom = r.pick([0.5, 1, 1, 2]);
    const to = p.map((v) => cut(v + r.range(-9, 9) / zoom));
    const hit = Tips.getUnboundArrowEndpointAtPoint(to as AnyElement, live, map, { value: zoom } as AnyElement);
    count(hit ? `tip ${hit.startOrEnd}` : "no tip");
    probes.push([to, zoom, hit ? [at.get(hit.arrow.id)!, hit.startOrEnd === "start" ? 0 : 1] : [-1, -1]]);
  }
  const width = r.pick([1, 2, 4]);
  const labels = arrows.map((e) => (["start", "end"] as const).map((end) => {
    const b = Tips.getTextBindingForArrowEndpoint(e as AnyElement, end, map, width);
    count(b ? `${b.textAlign} ${b.verticalAlign}` : "no side");
    return b ? [...b.fixedPoint, ["left", "center", "right"].indexOf(b.textAlign), ["top", "middle", "bottom"].indexOf(b.verticalAlign), ...b.anchor].map(short) : [];
  }));
  const { anchorRatio, anchorX } = Tips.getEndpointBoundTextDragAnchor(text as AnyElement);
  if (anchorRatio !== getTextAnchorRatios(text as AnyElement).x) throw new Error("anchor");
  tips.push({ elements: before, align: [text.textAlign, text.verticalAlign], text: list.length - 1, probes, width, labels, first: list.length, bound: Tips.isEndpointBoundText(text as AnyElement, map), anchor: [anchorRatio, short(anchorX)] });
}
writeFixture("shape", "arrow-endpoint-text", { tips });
console.log(seen);
