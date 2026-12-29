/** The Mermaid editor used in Excalidraw, mounted in Chromium for widget-code.ts. */
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import CodeMirrorEditor from "@excalidraw/excalidraw/components/TTDDialog/CodeMirrorEditor";

export type Example = [marked: string, ...keys: string[]];

function run([marked, ...keys]: Example) {
  const host = document.body.appendChild(document.createElement("div"));
  host.style.width = "600px";
  const root = createRoot(host);
  const text = marked.replace(/[@^]/g, "");
  const offset = (mark: string) => marked.slice(0, marked.indexOf(mark)).replace(/[@^]/g, "").length;
  flushSync(() => root.render(<CodeMirrorEditor value={text} onChange={() => {}} theme="light" />));
  const view = EditorView.findFromDOM(host.querySelector(".cm-content")!)!;
  view.contentDOM.style.fontFamily = "Cascadia";
  view.dispatch({ selection: { anchor: offset("^"), head: offset("@") } });
  const snapshot = () => {
    const { doc, selection } = view.state;
    const bytes = (pos: number) => new TextEncoder().encode(doc.sliceString(0, pos)).length;
    return [doc.toString(), bytes(selection.main.anchor), bytes(selection.main.head)] as const;
  };
  const [, at, head] = snapshot();
  const steps = keys.map(chord => {
    const parts = chord.split("+");
    const key = parts.pop()!;
    const shiftKey = parts.includes("shift");
    const event = new KeyboardEvent("keydown", {
      key: shiftKey && key.length === 1 ? key.toUpperCase() : key,
      // CodeMirror looks up the unshifted letter here for Ctrl+Shift+K and Ctrl+Shift+Z.
      keyCode: /^[a-z]$/.test(key) ? key.toUpperCase().charCodeAt(0) : 0,
      altKey: parts.includes("alt"), ctrlKey: parts.includes("ctrl"), shiftKey,
      bubbles: true, cancelable: true,
    });
    runScopeHandlers(view, event, "editor");
    return [chord, ...snapshot()];
  });
  root.unmount();
  host.remove();
  return { text, at, head, steps };
}

Object.assign(globalThis, { run: async (examples: Example[]) => {
  // Vertical motion depends on actual glyph widths. Use the app's bundled monospace font.
  await document.fonts.load("13px Cascadia", examples.map(([marked]) => marked).join(""));
  return examples.map(run);
} });
