import { expect, test } from "bun:test";
import { EXPORT_DATA_TYPES } from "@excalidraw/common";
import { getEmbedLink } from "@excalidraw/element";
import { layoutClipboardText, prepareClipboardPaste } from "../engine/clipboard";
import { chromiumExecutable } from "../engine/chromium";
import { DocumentStore } from "../engine/document";
import { convertToExcalidrawElements, getDefaultAppState, isCursorInFrame, type AppState } from "../engine/upstream";

test("provider URLs and embed code use source identity and intrinsic size without executing HTML", async () => {
  const youtube = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  const urls = await prepareClipboardPaste({ text: `${youtube}\r\nhttps://vimeo.com/76979871` });
  expect(urls.kind).toBe("embeddables");
  if (urls.kind !== "embeddables") throw new Error("Expected provider links");
  expect(urls.links.map(link => [link.link, link.width, link.height])).toEqual([
    [youtube, getEmbedLink(youtube)!.intrinsicSize.w, getEmbedLink(youtube)!.intrinsicSize.h],
    ["https://vimeo.com/76979871", 560, 315],
  ]);
  const instagram = await prepareClipboardPaste({ text: '<blockquote class="instagram-media" data-instgrm-permalink="https://www.instagram.com/p/BsOGulcndj-/?utm_source=ig_embed&amp;utm_campaign=loading"><div><a href="https://www.instagram.com/p/BsOGulcndj-/?utm_source=ig_embed&amp;utm_campaign=loading">View this post on Instagram</a></div></blockquote>\n<script async src="//www.instagram.com/embed.js"></script>' });
  expect(instagram.kind).toBe("embeddables");
  if (instagram.kind !== "embeddables") throw new Error("Expected source embed-code extraction");
  expect(instagram.links[0]!.link).toContain("instagram.com/p/BsOGulcndj-");
  expect((await prepareClipboardPaste({ text: `${youtube}\nA human caption` })).kind).toBe("text");
  expect((await prepareClipboardPaste({ text: "https://unlisted.example/page" })).kind).toBe("text");
  const malformed = await prepareClipboardPaste({ text: "https://vimeo.com/not-a-video-id" });
  expect(malformed.kind).toBe("embeddables"); expect(malformed.warnings).toEqual(["Invalid embed link format"]);
  expect(await prepareClipboardPaste({ text: youtube, plain: true })).toMatchObject({ kind: "text", text: youtube, plain: true });
});

test("SVG text becomes validated vector image bytes, while plain paste retains markup", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><path fill="red" d="M0 0h40v20H0z"/></svg>';
  const result = await prepareClipboardPaste({ text: svg });
  expect(result.kind).toBe("image");
  if (result.kind !== "image") throw new Error("Expected SVG image");
  expect([result.image.file.mimeType, result.image.width, result.image.height]).toEqual(["image/svg+xml", 40, 20]);
  expect(result.image.bytes.toString()).toContain("<path");
  const defaults = await prepareClipboardPaste({ text: '<svg><rect width="50" height="50" fill="red"/></svg>' });
  if (defaults.kind !== "image") throw new Error("Expected source default SVG dimensions");
  expect([defaults.image.width, defaults.image.height]).toEqual([50, 50]);
  const large = await prepareClipboardPaste({ text: '<svg width="3000" height="1500"><rect width="3000" height="1500" fill="red"/></svg>' });
  if (large.kind !== "image") throw new Error("Expected source SVG dimensions without asset scaling");
  expect([large.image.width, large.image.height]).toEqual([3000, 1500]);
  expect(await prepareClipboardPaste({ text: svg, plain: true })).toMatchObject({ kind: "text", text: svg });
  await expect(prepareClipboardPaste({ text: '<svg width="40" height="20"><image href="https://example.com/tracker.png"/></svg>' })).rejects.toThrow("external resource");
});

test("source clipboard formats distinguish full elements and programmatic skeletons from ordinary JSON", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "original", type: "rectangle", x: 0, y: 0, width: 120, height: 80, customData: { retained: [1, 2] } }] });
  const before = structuredClone(store.document);
  const clipboard = JSON.stringify({ type: EXPORT_DATA_TYPES.excalidrawClipboard, elements: store.document.elements, files: {} });
  const restored = await prepareClipboardPaste({ text: clipboard, plain: true });
  expect(restored).toMatchObject({ kind: "elements", retainSeed: true });
  if (restored.kind !== "elements") throw new Error("Expected full clipboard elements");
  expect(restored.elements[0]!.customData).toEqual({ retained: [1, 2] });
  const skeleton = await prepareClipboardPaste({ text: JSON.stringify({ type: EXPORT_DATA_TYPES.excalidrawClipboardWithAPI, elements: [{ type: "rectangle", x: 0, y: 0, label: { text: "API label" } }] }) });
  expect(skeleton.kind).toBe("elements");
  if (skeleton.kind !== "elements") throw new Error("Expected source skeleton conversion");
  expect(skeleton.elements.map(element => element.type).sort()).toEqual(["rectangle", "text"]);
  const unrelated = JSON.stringify({ elements: [{ application: "unrelated" }] });
  expect(await prepareClipboardPaste({ text: unrelated })).toMatchObject({ kind: "text", text: unrelated });
  expect(store.document).toEqual(before);
});

test.skipIf(!chromiumExecutable())("valid Mermaid uses the existing local parser and invalid candidates retain source text", async () => {
  const valid = await prepareClipboardPaste({ text: "flowchart LR\n A[Client] --> B[Server]" });
  expect(valid.kind).toBe("elements");
  if (valid.kind !== "elements") throw new Error("Expected editable Mermaid elements");
  expect(valid.elements.some(element => element.type === "rectangle")).toBe(true);
  expect(valid.elements.some(element => element.type === "arrow")).toBe(true);
  const invalid = "flowchart TD xx\nA", fallback = await prepareClipboardPaste({ text: invalid });
  expect(fallback).toMatchObject({ kind: "text", text: invalid }); expect(fallback.warnings).toHaveLength(1);
  expect(await prepareClipboardPaste({ text: "flowchart TD\nA", plain: true })).toMatchObject({ kind: "text", plain: true });
}, 30_000);

test("source multiline paste defaults to one text and plain paste keeps it together even with split enabled", () => {
  const appState: AppState = { ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 37, offsetTop: 19 };
  const input = { appState, point: { x: 300, y: 200 }, elements: [], viewport: { getSideInsets: () => ({ left: 0, right: 0 }), getSideUIRect: () => null }, frameAt: () => null };
  const text = "First\nSecond\n\nThird\n\n\nFourth", before = structuredClone(appState);
  const regular = layoutClipboardText({ ...input, text });
  expect(regular.elements).toHaveLength(1);
  const [first] = regular.elements;
  expect(first!.originalText).toBe(text);
  expect(first!.x + first!.width / 2).toBeCloseTo(300, 6); expect(first!.y + first!.height / 2).toBe(200);
  expect(Object.keys(regular.selectedElementIds).sort()).toEqual(regular.elements.map(element => element.id).sort()); expect(regular.captureRequested).toBe(true);
  expect(regular.toasts.at(-1)?.action?.label).toBeDefined();
  const splitOnPaste = { ...appState, splitOnPaste: true };
  expect(layoutClipboardText({ ...input, text, appState: splitOnPaste }).elements.map(element => element.originalText)).toEqual(["First", "Second", "Third", "Fourth"]);
  const plain = layoutClipboardText({ ...input, text, appState: splitOnPaste, plain: true });
  expect(plain.elements).toHaveLength(1); expect(plain.elements[0]!.originalText).toBe(text);
  expect(plain.toasts).toHaveLength(0);
  const empty = layoutClipboardText({ ...input, text: " \n\n " }); expect(empty.elements).toEqual([]); expect(empty.captureRequested).toBe(false);
  expect(appState).toEqual(before); expect(typeof document).toBe("undefined");
});

test("source viewport wrapping relocates text and queries its frame at the final position", () => {
  const appState: AppState = { ...getDefaultAppState(), width: 360, height: 240, offsetLeft: 30, offsetTop: 50, scrollX: -10, scrollY: -20, zoom: { value: 2 as AppState["zoom"]["value"] } };
  const elements = convertToExcalidrawElements([{ id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300, children: [] }], { regenerateIds: false }), before = structuredClone(elements);
  const queried: { x: number; y: number }[] = [];
  const result = layoutClipboardText({
    text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen", point: { x: 1000, y: 800 }, appState, elements,
    viewport: { getSideInsets: () => ({ left: 80, right: 40 }), getSideUIRect: () => null },
    frameAt: (point, scene) => { queried.push(point); return scene.getNonDeletedFramesLikes().find(frame => isCursorInFrame(point, frame, scene.getNonDeletedElementsMap())) ?? null; },
  });
  expect(result.elements).toHaveLength(1);
  const element = result.elements[0]!;
  expect(element.autoResize).toBe(false); expect(element.text).toContain("\n"); expect(element.width).toBeLessThanOrEqual(100);
  expect((element.x + appState.scrollX) * appState.zoom.value).toBeGreaterThanOrEqual(99.99);
  expect((element.y + appState.scrollY) * appState.zoom.value).toBeGreaterThanOrEqual(19.99);
  expect(element.frameId).toBe("frame"); expect(queried[0]).toEqual({ x: 1000, y: 800 }); expect(queried.length).toBeGreaterThan(1);
  expect(elements).toEqual(before);
});

test("source stats-panel re-layout runs without a React tree and retains one final text object", () => {
  const appState: AppState = { ...getDefaultAppState(), width: 500, height: 400, offsetLeft: 0, offsetTop: 0 };
  const result = layoutClipboardText({
    text: "A deliberately long sentence about native canvas layout. ".repeat(6), point: { x: 250, y: 70 }, appState, elements: [], frameAt: () => null,
    viewport: { getSideUIRect: name => name === "stats" ? { left: 300, right: 500, top: 0, bottom: 240 } : null, getSideInsets: names => ({ left: 0, right: names.includes("stats") ? 200 : 0 }) },
  });
  expect(result.elements).toHaveLength(1);
  const element = result.elements[0]!;
  expect(element.width).toBeLessThanOrEqual(260); expect(element.x + element.width).toBeLessThanOrEqual(280.01);
  expect(result.selectedElementIds).toEqual({ [element.id]: true }); expect(result.captureRequested).toBe(true); expect(typeof document).toBe("undefined");
});
