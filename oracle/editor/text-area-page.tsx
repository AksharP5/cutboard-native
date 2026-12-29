/** Runs inside Chromium for `text-area.ts`: the real `App` with a text to edit. */
import { createRoot } from "react-dom/client";
import { newElement, newTextElement } from "@excalidraw/element";
import { Excalidraw } from "@excalidraw/excalidraw";
import { getNormalizedZoom } from "@excalidraw/excalidraw/scene/normalize";

import type { Radians } from "@excalidraw/math";
import type { TextCase } from "./text-area";

const root = createRoot(document.body.appendChild(Object.assign(document.createElement("main"), { style: "position:fixed;inset:0" })));
const { h } = window;
const frame = () => new Promise(requestAnimationFrame);
let count = 0;

/** `letters` are what will be written into the text: a font that comes late is not measured with. */
const open = async (c: TextCase, letters: string) => {
  await new Promise<void>(done => root.render(<Excalidraw key={++count} onInitialize={() => done()} initialData={{ appState: { zenModeEnabled: true } }} />));
  while (h.state.isLoading) await frame();
  await document.fonts.load("20px Excalifont, Xiaolai", c.text + letters);
  const text = newTextElement({
    text: c.text, originalText: c.text, x: 300, y: 260, fontSize: c.size ?? 20, fontFamily: c.family ?? 5, textAlign: c.align ?? "left", angle: (c.angle ?? 0) as Radians,
    containerId: c.box ? "box" : null, ...(c.box ? { textAlign: "center", verticalAlign: "middle" } : {}),
    renderEnvironment: h.app.renderEnvironment,
  });
  Object.assign(text, { id: "text", x: 300, y: 260 }, c.width && { width: c.width, autoResize: false });
  const box = newElement({ type: "rectangle", x: 300, y: 200, width: c.box, height: 180, boundElements: [{ type: "text", id: "text" }] });
  h.elements = c.box ? [Object.assign(box, { id: "box" }), text] : [text];
  h.setState({ selectedElementIds: { [c.box ? "box" : "text"]: true }, zoom: { value: getNormalizedZoom(c.zoom ?? 1) } });
  await frame();
};

const area = () => document.querySelector<HTMLTextAreaElement>(".excalidraw-wysiwyg");
/** Whether the text is being edited, or is within a few frames. */
const isEditing = async () => {
  for (let n = 0; n < 60; n++) {
    if (area() && document.activeElement === area()) return true;
    await frame();
  }
  return false;
};
/** Where a part of the box of the text is in the window. */
const at = (u: number, v: number) => {
  const e = h.elements.find(({ id }) => id === "text")!, z = h.state.zoom.value;
  const [x, y] = [(u - 0.5) * e.width, (v - 0.5) * e.height];
  return [(e.x + e.width / 2 + x * Math.cos(e.angle) - y * Math.sin(e.angle) + h.state.scrollX) * z, (e.y + e.height / 2 + x * Math.sin(e.angle) + y * Math.cos(e.angle) + h.state.scrollY) * z];
};
const bytes = (value: string, offset: number) => new TextEncoder().encode(value.slice(0, offset)).length;
/** The other way around: UTF-16 units before a byte offset of the text. */
const units = (offset: number) => new TextDecoder().decode(new TextEncoder().encode(area()!.value).slice(0, offset)).length;
const read = () => {
  const f = area(), e = h.elements.find(({ id }) => id === "text");
  if (e?.type !== "text") throw new Error("The text element is missing");
  if (!f) return { text: e.originalText, isOver: true };
  const [start, end] = [bytes(f.value, f.selectionStart), bytes(f.value, f.selectionEnd)];
  const [anchor, head] = f.selectionDirection === "backward" ? [end, start] : [start, end];
  return { text: f.value, shown: e.text, scene: e.originalText, anchor, head, width: e.width, height: e.height, scroll: [h.state.scrollX, h.state.scrollY] };
};

Object.assign(globalThis, { open, isEditing, area, at, units, read, frame });
