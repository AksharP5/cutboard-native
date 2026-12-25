/** What the scripts about texts share. */
import { API } from "../helpers/api";
import { labelled, onScreen, textAt } from "./random";

import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/element/types";
import type { Case, Recorder } from "./recorder";

export type Any = Parameters<typeof API.createElement>[0];

export const shape = (more: Partial<Any> & { type: string }) => API.createElement({ id: `${more.type}1`, x: 100, y: 100, width: 200, height: 100, ...more } as Any);

export const LONG = "Excalidraw is an opensource virtual collaborative whiteboard for sketching hand-drawn like diagrams!";

/** Puts `text` in place of all of it. */
export async function write(r: Recorder, text: string) {
  await r.select();
  await r.type(text);
}

export const finish = (r: Recorder) => r.press("Escape");

/** Types into the text being edited and finishes. */
export async function say(r: Recorder, text: string) {
  await write(r, text);
  await finish(r);
}

/** The text being edited or, if none is, the last one. */
export const textOf = (r: Recorder) =>
  (r.elements.find(element => element.id === r.h.state.editingTextElement?.id) ?? r.elements.filter(element => element.type === "text").at(-1)) as ExcalidrawTextElement;

/** A point of an element on the screen, by its box: 0 to 1 from the top left. */
export const at = (r: Recorder, element: ExcalidrawElement, u = 0.5, v = 0.5) => {
  const [x, y] = onScreen(r, element.x + element.width * u, element.y + element.height * v);
  return [Math.round(x), Math.round(y)] as const;
};

export async function toolClick(r: Recorder, x: number, y: number, options: Parameters<Recorder["click"]>[2] = {}) {
  await r.tool("text");
  await r.click(x, y, options);
}

export const selecting = (...ids: string[]) => ({ selectedElementIds: Object.fromEntries(ids.map(id => [id, true as const])) });

/** A text that wraps at 300 pixels. */
export const wrapped = (more: Partial<ExcalidrawTextElement> = {}) => ({
  ...textAt("text1", 200, 200, "this is it my friends\nald aksdl askdlasdk"),
  width: 300, height: 50, originalText: "this is it my friends ald aksdl askdlasdk", autoResize: false, ...more,
}) as ExcalidrawTextElement;

export { API, labelled, textAt };
export type { Case, Recorder };
