import {
  computeBoundTextPosition, getBoundTextMaxWidth, measureText, wrapText,
} from "@excalidraw/element";
import { getFontString, getLineHeight } from "@excalidraw/common";

import { createNativeCanvas } from "../engine/upstream";
import type { rng } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";

type Rng = ReturnType<typeof rng>;

const COLORS = ["#1e1e1e", "#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#1971c280"];
const FILLS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99", "#d0bfff80"];
const FAMILIES = [1, 2, 3, 5, 5, 6, 7, 8] as const;
const WORDS = ["Hello", "box", "server", "A longer label", "fi fl ffi", "Tj AV To", "42%", "node_1", "Quick brown fox", "éàü", "Łódź"];

/** A small picture with a gradient, an edge and transparency, so scaling and cropping show. */
export function picture(r: Rng, width: number, height: number) {
  const canvas = createNativeCanvas(width, height);
  const context = canvas.getContext("2d");
  const wash = context.createLinearGradient(0, 0, width, height);
  wash.addColorStop(0, `rgb(${r.int(0, 255)}, 80, 200)`);
  wash.addColorStop(1, `rgb(250, ${r.int(0, 255)}, 40)`);
  context.fillStyle = wash;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#ffffffaa";
  context.fillRect(width / 4, height / 4, width / 3, height / 3);
  context.clearRect(width * 0.7, height * 0.1, width * 0.2, height * 0.3);
  return `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
}

export type SceneOptions = {
  area?: number;
  images?: boolean;
  frames?: boolean;
  links?: boolean;
  embeds?: boolean;
  /** Text of many scripts and with several lines. */
  text?: boolean;
  opacity?: boolean;
  sticky?: boolean;
  /** The largest pictures. */
  pictures?: [number, number];
};

export function sceneMaker(r: Rng, options: SceneOptions = {}) {
  const area = options.area ?? 300;
  const make = elementMaker(r, area);
  const elements: AnyElement[] = [];
  const files: Record<string, unknown> = {};
  const style = () => ({
    strokeColor: r.pick(COLORS), backgroundColor: r.pick(FILLS),
    fillStyle: r.pick(["solid", "hachure", "cross-hatch", "zigzag"]),
    opacity: options.opacity !== false && r.next() < 0.2 ? r.int(10, 95) : 100,
    link: options.links !== false && r.next() < 0.15 ? r.pick(["https://example.com/a?b=1&c=2", "https://excalidraw.com/?element=abc"]) : null,
  });

  const text = (props: Record<string, unknown> = {}, maxWidth?: number): AnyElement => {
    const fontFamily = r.pick(FAMILIES);
    const fontSize = r.pick([16, 20, 28, 36, cut(r.range(9, 50))]);
    const lineHeight = getLineHeight(fontFamily);
    let content = Array.from({ length: r.int(1, 3) }, () => r.pick(WORDS)).join(r.next() < 0.4 ? "\n" : " ");
    const font = getFontString({ fontFamily, fontSize });
    if (maxWidth) content = wrapText(content, font, Math.max(10, maxWidth));
    const size = measureText(content, font, lineHeight);
    return make("text", {
      ...style(), backgroundColor: "transparent", link: null,
      text: content, originalText: content, fontFamily, fontSize, lineHeight,
      width: size.width, height: size.height, textAlign: r.pick(["left", "center", "right"]), ...props,
    });
  };
  const add = (element: AnyElement) => {
    elements.push(element);
    return element;
  };
  const map = () => new Map(elements.map((e) => [e.id, e])) as any;

  const shape = (type: Parameters<typeof make>[0], props: Record<string, unknown> = {}) => add(make(type, { ...style(), ...props }));
  const labelled = (type: "rectangle" | "diamond" | "ellipse" | "arrow" | "stickynote", props: Record<string, unknown> = {}) => {
    const container = shape(type, type === "arrow" ? props : { width: cut(r.range(90, 260)), height: cut(r.range(80, 200)), ...props });
    const label = text({}, 80);
    Object.assign(label, {
      containerId: container.id, textAlign: "center", verticalAlign: "middle", frameId: container.frameId, opacity: container.opacity,
      angle: type === "arrow" ? 0 : container.angle,
    });
    container.boundElements = [{ id: label.id, type: "text" }];
    elements.push(label);
    if (type !== "arrow") {
      const width = getBoundTextMaxWidth(container, label);
      label.text = wrapText(label.originalText, getFontString(label), Math.max(10, width));
      Object.assign(label, measureText(label.text, getFontString(label), label.lineHeight));
    }
    Object.assign(label, computeBoundTextPosition(container, label, map()));
    return container;
  };
  const image = (props: Record<string, unknown> = {}) => {
    const kind = r.next();
    const [most, tallest] = options.pictures ?? [160, 120];
    const [w, h] = [r.int(Math.min(20, most / 2), most), r.int(Math.min(20, tallest / 2), tallest)];
    const id = `file${Object.keys(files).length}`;
    if (kind > 0.25) files[id] = { mimeType: "image/png", id, dataURL: picture(r, w, h), created: 1 };
    const crop = r.next() < 0.4 ? { x: cut(w * 0.2), y: cut(h * 0.1), width: cut(w * 0.6), height: cut(h * 0.7), naturalWidth: w, naturalHeight: h } : null;
    return shape("image", {
      width: cut(r.range(40, 240)), height: cut(r.range(40, 200)), fileId: id, crop, status: kind < 0.12 ? "error" : "saved",
      scale: [r.pick([1, 1, -1]), r.pick([1, 1, -1])], roundness: r.pick([null, null, { type: 3 }]), ...props,
    });
  };
  const frame = (props: Record<string, unknown> = {}) => shape(r.pick(["frame", "frame", "magicframe"]), {
    width: cut(r.range(150, 360)), height: cut(r.range(120, 300)), link: null, name: r.pick([null, "My frame", "A frame with quite a long name in it"]), ...props,
  });
  return { elements, files, make, style, text, add, shape, labelled, image, frame };
}

/** A scene with a bit of everything. */
export function randomScene(r: Rng, count: number, options: SceneOptions = {}) {
  const maker = sceneMaker(r, options);
  const frames: string[] = [];
  const place = () => (frames.length && r.next() < 0.5 ? { frameId: r.pick(frames) } : {});
  if (options.frames !== false && r.next() < 0.5) {
    for (let i = 0; i < r.int(1, 2); i++) frames.push(`e${maker.elements.length + 0}`);
  }
  for (let i = 0; i < count; i++) {
    const kind = r.next();
    const props = place();
    if (kind < 0.1) maker.add(maker.text(props));
    else if (kind < 0.3) maker.labelled(r.pick(["rectangle", "diamond", "ellipse", "arrow"]), props);
    else if (kind < 0.35 && options.sticky !== false) maker.labelled("stickynote", { ...props, backgroundColor: "#ffdf6b" });
    else if (kind < 0.45 && options.images !== false) maker.image(props);
    else if (kind < 0.5 && options.embeds !== false) {
      maker.shape(r.pick(["embeddable", "iframe"]), { ...props, width: cut(r.range(80, 260)), height: cut(r.range(60, 200)), link: r.pick([null, "https://example.com/embed"]) });
    } else maker.shape(r.pick(["rectangle", "diamond", "ellipse", "line", "arrow", "freedraw", "freedraw"]), props);
  }
  const { elements, files } = maker;
  // Children come before their frames, as the editor keeps them.
  const boxes = frames.map((id) => ({ ...maker.make("frame"), ...{ width: cut(r.range(150, 360)), height: cut(r.range(120, 300)), id: `frame-${id}`, name: r.pick([null, "My frame"]), strokeColor: "#bbb" } }));
  for (const e of elements) if (e.frameId) e.frameId = `frame-${e.frameId}`;
  return { elements: [...elements, ...boxes], files };
}
