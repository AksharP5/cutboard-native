/**
 * The world around the editor for scripts: the clipboard, dragged files, file dialogs, the network and the popup of a
 * link. `replay.test.tsx` puts the stand-ins for the browser in place; `app/editor/outside_tests.blood` plays the other
 * side.
 */
import { vi } from "vitest";
import { act, fireEvent } from "../test-utils";

import { duplicateElements, syncInvalidIndices } from "@excalidraw/element";
import { createPasteEvent } from "../../clipboard";
import { prepareElementsForExport } from "../../data";
import { distributeLibraryItemsOnSquareGrid } from "../../data/library";
import { API } from "../helpers/api";
import * as confirm from "../../components/OverwriteConfirm/OverwriteConfirmState";
import { fileOf, png, readable, withoutRandom, world } from "./browser";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState, LibraryItems } from "../../types";
import type { ActionName } from "../../actions/types";
import type { Answers, TestFile } from "./browser";
import type { Case, Recorder } from "./recorder";

/** Before the clock is taken over. */
const later = globalThis.setTimeout;

const { h } = window;

export const textFile = (name: string, type: string, content: string, path?: string): TestFile => ({
  name, type, data: Buffer.from(content).toString("base64"), path,
});

export const pngFile = (width: number, height: number, shade?: number, name = "picture.png"): TestFile => ({
  name, type: "image/png", data: png(width, height, shade).toString("base64"),
});

let library: LibraryItems = [];
const known = new WeakMap<Recorder, ReturnType<typeof worldOf>>();

export type Outside = ReturnType<typeof worldOf>;

export type Part = Parameters<typeof API.createElement>[0];
export const scene = (...parts: Part[]) => syncInvalidIndices(parts.map(part => API.createElement(part))) as ExcalidrawElement[];
export const box = (id: string, x: number, y: number, more: Partial<Part> = {}): Part => ({ type: "rectangle", id, x, y, width: 50, height: 50, ...more }) as Part;
export const frame = (id: string, x: number, y: number, width: number, height: number): Part => ({ type: "frame", id, x, y, width, height }) as Part;

/** A case that plays with the world around the editor. */
export const one = (name: string, script: (o: Outside, r: Recorder) => Promise<unknown>, elements: Part[] = [], state: Partial<AppState> = {}): Case => ({
  name, watch, inWorld: true, setup: () => { library = []; return { elements: scene(...elements), state }; }, script: async r => void (await script(outside(r), r)),
});
/** Any case, with that world around it. */
export const inWorld = (one: Case): Case => ({
  ...one, watch, inWorld: true,
  setup: () => { library = []; return typeof one.setup === "function" ? one.setup() : one.setup ?? {}; },
  script: async r => { outside(r); await one.script(r); },
});

/** What a script does around the editor. */
export function outside(r: Recorder): Outside {
  if (!known.has(r)) known.set(r, worldOf(r));
  return known.get(r)!;
}

/** Lets promises, file readers and timers that are due finish. */
async function settle() {
  await act(async () => {
    const isBusy = () => h.state.isLoading || h.elements.some(element => element.type === "image" && !element.isDeleted && !element.fileId);
    for (let i = 0; i < 12 || (i < 1000 && isBusy()); i++) {
      await new Promise(done => later(done, 1));
      await vi.advanceTimersByTimeAsync(0);
    }
  });
  library = await h.app.library.getLatestLibrary();
}

export const watch: Case["watch"] = r => {
  const { h } = r;
  const s = h.state;
  return r.rename({
    linkPopup: s.showHyperlinkPopup || null,
    embed: s.activeEmbeddable && [r.named(s.activeEmbeddable.element.id), s.activeEmbeddable.state],
    sidebar: s.openSidebar?.tab ?? null,
    error: s.errorMessage,
    files: Object.values(h.app.files).map(file => `${r.named(file.id)} ${file.mimeType}`).sort(),
    splits: s.splitOnPaste,
    background: s.viewBackgroundColor,
    grid: s.gridModeEnabled,
    name: h.app.getName(),
    activeFile: s.fileHandle?.name ?? null,
    toastButton: s.toast?.action?.label ?? null,
    library: library.map(({ status, name, elements }) => withoutRandom({ status, name, elements })),
    tooltip: document.querySelector(".excalidraw-tooltip--visible")?.textContent ?? null,
  }) as { [key: string]: unknown };
};

const held = (mods = "") => ({ shiftKey: mods.includes("shift"), ctrlKey: mods.includes("ctrl"), altKey: mods.includes("alt") });

export type Pasted = { text?: string; html?: string; files?: TestFile[] };
export type Dropped = { mods?: string; files?: TestFile[]; text?: string; library?: string; libraryItems?: string[] };

function worldOf(r: Recorder) {
  Object.assign(document, { elementFromPoint: () => r.canvas, execCommand: () => false });
  Object.defineProperty(window, "open", {
    configurable: true,
    value: (url?: string) => {
      const opened = { opener: null, set location(to: string) { r.out.push({ opened: to }); } };
      if (url) r.out.push({ opened: url });
      return opened;
    },
  });
  vi.spyOn(confirm, "openConfirmModal").mockImplementation(async () => {
    r.out.push({ asked: "replace" });
    return world.answers.confirm ?? false;
  });
  window.EXCALIDRAW_EXPORT_SOURCE = "https://excalidraw.com";
  world.out = r.out;

  const step = (step: { do: string; [key: string]: unknown }, play: () => void, answers: Answers = {}, wait?: number) => {
    world.answers = answers;
    r.settle = settle;
    return r.step({ ...step, ...(Object.keys(answers).length ? { answers } : {}), ...(wait ? { wait } : {}) }, play)
      .finally(() => { r.settle = undefined; world.answers = {}; });
  };
  const focus = () => document.querySelector<HTMLElement>(".excalidraw-container")!.focus();
  const popup = () => document.querySelector<HTMLElement>(".excalidraw-hyperlinkContainer")!;

  return {
    /** The key, and the event that the browser sends after it. */
    paste({ text, html, files }: Pasted, { isPlain = false, answers = {} as Answers, wait = 0 } = {}) {
      return step({ do: "paste", text, html, files, isPlain }, () => {
        focus();
        fireEvent.keyDown(document, { key: isPlain ? "V" : "v", code: "KeyV", ctrlKey: true, shiftKey: isPlain });
        document.dispatchEvent(createPasteEvent({
          types: { ...(text === undefined ? {} : { "text/plain": text }), ...(html === undefined ? {} : { "text/html": html }) },
          files: (files ?? []).map(fileOf),
        }));
      }, answers, wait);
    },
    /** `c` or `x`. */
    async copy(key: "c" | "x" = "c", answers: Answers = {}) {
      const data = new DataTransfer();
      let copied = "";
      await step({ do: "clipboardKey", key }, () => {
        focus();
        const isFree = fireEvent.keyDown(document, { key, code: `Key${key.toUpperCase()}`, ctrlKey: true });
        if (isFree) document.dispatchEvent(Object.assign(new Event(key === "c" ? "copy" : "cut", { bubbles: true, cancelable: true }), { clipboardData: data }));
        copied = data.getData("text/plain");
        if (copied) r.out.push({ copied: readable(copied) });
      }, answers);
      return copied;
    },
    drop(x: number, y: number, { mods, files = [], text, library, libraryItems }: Dropped, answers: Answers = {}) {
      return step({ do: "drop", x, y, mods, files, text, library, libraryItems }, () => {
        const event = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y, ...held(mods) });
        const data = new DataTransfer();
        for (const file of files) data.items.add(fileOf(file));
        if (text !== undefined) data.setData("text/plain", text);
        if (library !== undefined) data.setData("application/vnd.excalidrawlib+json", library);
        if (libraryItems) data.setData("application/vnd.excalidrawlib.ids+json", JSON.stringify({ itemIds: libraryItems }));
        Object.defineProperty(event, "dataTransfer", { value: data });
        fireEvent(r.canvas, event);
      }, answers);
    },
    action(name: ActionName, answers: Answers = {}) {
      return step({ do: "action", name }, () => { h.app.actionManager.executeAction(h.app.actionManager.actions[name]!, "api"); }, answers);
    },
    tool(tool: "image", answers: Answers) {
      return step({ do: "tool", tool }, () => { h.app.setActiveTool({ type: tool } as any); }, answers);
    },
    toastButton() {
      return step({ do: "toastButton" }, () => { fireEvent.click(document.querySelector(".Toast__action")!); });
    },
    /** Clicks one of the charts, or the text, that a pasted table can become. */
    chart(kind: "bar" | "line" | "radar" | "text") {
      const label = { bar: "Bar chart", line: "Line chart", radar: "Radar chart", text: "Plain text" }[kind];
      return step({ do: "chart", kind }, () => { fireEvent.click(document.querySelector(`.ChartPreview[aria-label="${label}"]`)!); });
    },
    /** Types into the field of the popup and presses Enter, or clicks one of its buttons. */
    link(what: "type" | "edit" | "remove", value = "", element = "") {
      return step({ do: "link", what, value, element: r.named(element) }, () => {
        if (what !== "type") return void fireEvent.click(popup().querySelector(`.excalidraw-hyperlinkContainer--${what}`)!);
        const field = popup().querySelector("input")!;
        fireEvent.change(field, { target: { value } });
        fireEvent.keyDown(field, { key: "Enter" });
      });
    },
    /** Takes what the dialog offers to link to, or what is typed there. */
    confirmTarget(typed?: string) {
      const field = document.querySelector<HTMLInputElement>(".ElementLinkDialog__input input")!;
      return step({ do: "link", what: "confirm", value: typed ?? field.value }, () => {
        if (typed !== undefined) fireEvent.change(field, { target: { value: typed } });
        fireEvent.click(document.querySelector(".ElementLinkDialog__actions .Dialog__action-button--primary")!);
      });
    },
    cancelTarget() {
      return step({ do: "link", what: "cancel" }, () => { fireEvent.click(document.querySelector(".ElementLinkDialog__actions button")!); });
    },
    exportImage(how: { kind: "png" | "svg"; toClipboard?: boolean; selectedOnly?: boolean }, answers: Answers = {}) {
      return step({ do: "exportImage", ...how }, () => {
        const { exportedElements, exportingFrame } = prepareElementsForExport(h.elements, h.state, Boolean(how.selectedOnly));
        const type = how.toClipboard ? (how.kind === "png" ? "clipboard" : "clipboard-svg") : how.kind;
        void h.app.onExportImage(type as any, exportedElements, { exportingFrame });
      }, answers);
    },
    addLibrary(content: string) {
      return step({ do: "restoreLibrary", text: content }, () => {
        void h.app.library.updateLibrary({ libraryItems: new Blob([content], { type: "application/vnd.excalidrawlib+json" }), merge: false, defaultStatus: "unpublished" });
      });
    },
    /** Clicks items in the menu of the library. */
    insertLibrary(ids: string[]) {
      return step({ do: "insertLibrary", ids }, () => {
        const items = library.filter(item => ids.includes(item.id)).map(item => ({
          ...item,
          elements: duplicateElements({ type: "everything", elements: item.elements, randomizeSeed: true, preserveFrameChildrenOrder: true }).duplicatedElements,
        }));
        h.app.onInsertElements(distributeLibraryItemsOnSquareGrid(items));
      });
    },
  };
}
