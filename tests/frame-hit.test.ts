import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createUserAgentDescriptor, type EditorInterface } from "@excalidraw/common";
import { SceneHitTest } from "../engine/hit";
import { getDefaultAppState, newElement, newFrameElement, type AppState, type ExcalidrawElement, type ExcalidrawFrameElement } from "../engine/upstream";
import { nativeReviewRequired } from "../scripts/upstream";

// The production host has no DOM. Only this isolated reference process constructs App.
const oracle = String.raw`
import { parseHTML } from "linkedom";
import App from "@excalidraw/excalidraw/components/App";
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from "@excalidraw/excalidraw/appState";
import { createNativeCanvas, getDefaultAppState, renderEnvironment } from "./engine/upstream";
const cases = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
const create = document.createElement.bind(document);
document.createElement = (name, ...args) => name === "canvas" ? createNativeCanvas() : create(name, ...args);
Object.defineProperty(globalThis, "document", { value: document, configurable: true });
const app = new App({ ownerDocument: document, renderEnvironment: renderEnvironment(), UIOptions: DEFAULT_UI_OPTIONS, imageOptions: DEFAULT_IMAGE_OPTIONS, detectScroll: false, handleKeyboardGlobally: false, isCollaborating: false, aiEnabled: false });
console.log(JSON.stringify(cases.map(input => {
  app.state = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, ...input.appState };
  app.scene.replaceAllElements(input.elements);
  return app.getTopLayerFrameAtSceneCoords(input.point, input.options)?.id ?? null;
})));
process.exit(0);
`;

const editorInterface: EditorInterface = {
  formFactor: "desktop", desktopUIMode: "full", userAgent: createUserAgentDescriptor(""),
  isTouchScreen: false, canFitSidebar: true, isLandscape: true,
};
const state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
const frame = (id: string, patch: Partial<ExcalidrawFrameElement> = {}) => ({ ...newFrameElement({ x: 0, y: 0, width: 400, height: 400 }), id, ...patch });
const cover = (patch: Partial<ReturnType<typeof newElement>> = {}) => ({ ...newElement({ type: "rectangle", x: 50, y: 50, width: 300, height: 300, backgroundColor: "#ff0000" }), id: "cover", ...patch });
type Case = {
  name: string; elements: ExcalidrawElement[]; point: { x: number; y: number };
  options?: Parameters<SceneHitTest["getTopLayerFrameAtSceneCoords"]>[1]; appState?: Partial<AppState>; expected: string | null;
};

test("frame targets match actual App for locks, occlusion, nesting, exclusions and existing children", async () => {
  const point = { x: 150, y: 150 }, lower = frame("lower"), upper = frame("upper", { x: 100, y: 100 });
  const cases: Case[] = [
    { name: "empty frame interior", elements: [lower], point, expected: "lower" },
    { name: "locked frame is not an insertion target", elements: [frame("locked", { locked: true })], point, expected: null },
    { name: "filled unframed overlay occludes frame", elements: [lower, cover()], point, expected: null },
    { name: "locked overlay still occludes frame", elements: [lower, cover({ locked: true })], point, expected: null },
    { name: "transparent interior yields to frame", elements: [lower, cover({ backgroundColor: "transparent" })], point, expected: "lower" },
    { name: "selected transparent bounds occlude frame", elements: [lower, cover({ backgroundColor: "transparent" })], appState: { selectedElementIds: { cover: true } }, point, expected: null },
    { name: "topmost frame wins uncovered overlap", elements: [lower, upper], point, expected: "upper" },
    { name: "topmost child's membership wins overlap", elements: [lower, upper, cover({ frameId: "lower" })], point, expected: "lower" },
    { name: "current frame retained beneath overlay", elements: [lower, upper, cover()], point, options: { currentFrameId: "lower" }, expected: "lower" },
    { name: "excluded moving overlay yields to frame", elements: [lower, upper, cover()], point, options: { excludeElementIds: { cover: true } }, expected: "upper" },
    { name: "current frame must still contain pointer", elements: [frame("lower", { width: 100 }), upper, cover()], point, options: { currentFrameId: "lower" }, expected: null },
    { name: "deleted frames never receive new children", elements: [lower, frame("deleted", { isDeleted: true })], point, expected: "lower" },
    { name: "outside scene", elements: [lower, upper, cover()], point: { x: 1000, y: 1000 }, expected: null },
    { name: "unlocked frame outline is a frame hit", elements: [lower], point: { x: 0, y: 150 }, expected: "lower" },
    { name: "locked upper outline occludes lower frame", elements: [lower, frame("locked", { x: 100, y: 100, locked: true })], point: { x: 100, y: 150 }, expected: null },
    { name: "elements below frame do not occlude", elements: [cover(), lower], point, expected: "lower" },
  ];
  const before = structuredClone(cases);
  const child = Bun.spawn([process.execPath, "-e", oracle], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(cases)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  const source: unknown = JSON.parse(stdout);
  const actual = cases.map(input => new SceneHitTest(input.elements, { ...state, ...input.appState }, { editorInterface }).getTopLayerFrameAtSceneCoords(input.point, input.options)?.id ?? null);
  expect(actual).toEqual(cases.map(input => input.expected));
  expect<unknown>(actual).toEqual(source);
  expect(cases).toEqual(before);
  expect(typeof document).toBe("undefined");
  expect(nativeReviewRequired(["packages/excalidraw/components/App.tsx"])).toEqual(["packages/excalidraw/components/App.tsx"]);
});
