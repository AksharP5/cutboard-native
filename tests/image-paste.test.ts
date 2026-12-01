import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { layoutPastedImages } from "../engine/image-paste";
import { getCommonBounds, getDefaultAppState, newFrameElement, newImageElement, type AppState, type FileId } from "../engine/upstream";
import { nativeReviewRequired } from "../scripts/upstream";

// The actual App owns private arrow methods and browser trail constructors.
// Run its reference host in a child so neither DOM globals nor editor state leak into other tests.
const oracle = String.raw`
import { parseHTML } from "linkedom";
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from "@excalidraw/excalidraw/appState";
import App from "@excalidraw/excalidraw/components/App";
import { createNativeCanvas, getDefaultAppState, positionElementsOnGrid, renderEnvironment } from "./engine/upstream";
const cases = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
const createElement = document.createElement.bind(document);
document.createElement = (name, ...args) => name === "canvas" ? createNativeCanvas() : createElement(name, ...args);
const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
Object.defineProperty(globalThis, "document", { value: document, configurable: true });
try {
  const app = new App({ ownerDocument: document, renderEnvironment: renderEnvironment(), UIOptions: DEFAULT_UI_OPTIONS, imageOptions: DEFAULT_IMAGE_OPTIONS, detectScroll: false, handleKeyboardGlobally: false, isCollaborating: false, aiEnabled: false });
  const placeholder = Reflect.get(app, "newImagePlaceholder"), dimensions = Reflect.get(app, "getImageNaturalDimensions");
  if (typeof placeholder !== "function" || typeof dimensions !== "function") throw new Error("Upstream image controller changed");
  const output = cases.map(input => {
    app.state = { ...getDefaultAppState(), ...input.appState };
    app.scene.replaceAllElements(input.scene);
    const padding = 50 / app.state.zoom.value;
    const placeholders = positionElementsOnGrid(input.images.map(() => placeholder({ sceneX: input.point.x, sceneY: input.point.y })), input.point.x, input.point.y, padding);
    const initialized = placeholders.map((element, index) => Object.assign(element, dimensions(element, input.images[index])));
    return positionElementsOnGrid(initialized, input.point.x, input.point.y, padding).map(({x,y,width,height,crop,frameId,opacity}) => ({x,y,width,height,crop,frameId,opacity}));
  });
  console.log(JSON.stringify(output));
} finally {
  if (previous) Object.defineProperty(globalThis, "document", previous);
  else Reflect.deleteProperty(globalThis, "document");
}
process.exit(0);
`;

function image(naturalWidth: number, naturalHeight: number, frameId: string | null = null) {
  return { naturalWidth, naturalHeight, element: newImageElement({ type: "image", x: 0, y: 0, width: 100, height: 100, fileId: "image-file" as FileId, frameId, opacity: 37 }) };
}

const geometry = (elements: ReturnType<typeof layoutPastedImages>) => elements.map(({ x, y, width, height, crop, frameId, opacity }) => ({ x, y, width, height, crop, frameId, opacity }));

test("native image sizing and grid layout match actual private App policy across zoom, aspect ratio and frame assignment", async () => {
  const state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, currentItemOpacity: 37 };
  const cases = [
    { images: [image(16, 8)], appState: state, point: { x: 650, y: 400 }, scene: [] },
    { images: [image(2400, 1600)], appState: state, point: { x: 650, y: 400 }, scene: [] },
    ...[0.25, 2].map(zoom => ({ images: [image(2400, 1600)], appState: { ...state, zoom: { value: zoom as AppState["zoom"]["value"] } }, point: { x: 650, y: 400 }, scene: [] })),
    { images: [image(2000, 10)], appState: { ...state, height: 801 }, point: { x: 650, y: 400 }, scene: [] },
    { images: [image(80, 40, "frame"), image(40, 80, "frame"), image(100, 100, "frame")], appState: { ...state, gridModeEnabled: true, gridSize: 20 as AppState["gridSize"], zoom: { value: 2 as AppState["zoom"]["value"] } }, point: { x: 103, y: 107 }, scene: [{ ...newFrameElement({ x: 0, y: 0, width: 300, height: 300 }), id: "frame" }] },
    { images: [image(2400, 1600)], appState: { ...state, height: 801 }, point: { x: 650, y: 400 }, scene: [] },
    { images: [image(2400, 1600)], appState: { ...state, height: 200, zoom: { value: 0.25 as AppState["zoom"]["value"] } }, point: { x: 650, y: 400 }, scene: [] },
  ];
  const before = structuredClone(cases), child = Bun.spawn([process.execPath, "-e", oracle], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(cases)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  const expected: unknown = JSON.parse(stdout);
  expect(expected).toEqual(cases.map(input => geometry(layoutPastedImages(input))));
  expect(cases).toEqual(before); expect(typeof document).toBe("undefined");
  const single = layoutPastedImages(cases[1]!)[0]!;
  expect([single.x, single.y, single.width, single.height]).toEqual([350, 200, 600, 400]);
  const panoramic = layoutPastedImages(cases[4]!)[0]!;
  expect(panoramic.width).toBe(2000);
  const group = layoutPastedImages(cases[5]!);
  expect(group.map(element => [element.x, element.y, element.width, element.height])).toEqual([[30.5, 4.5, 80, 40], [135.5, 4.5, 40, 80], [53, 109.5, 100, 100]]);
  expect(group.every(element => element.frameId === "frame" && element.crop === null && element.opacity === 37)).toBe(true);
  const bounds = getCommonBounds(group);
  expect([(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]).toEqual([103, 107]);
  expect(layoutPastedImages(cases[6]!)[0]!.height).toBe(400);
  expect(layoutPastedImages(cases[7]!)[0]!.height).toBe(160);
});

test("image layout preserves caller metadata, handles no images, and its private source owner requires upstream review", () => {
  const appState = { ...getDefaultAppState(), height: 800 }, element = image(80, 40).element;
  const input = { images: [{ element: { ...element, customData: { provenance: "private", extension: [1, 2] } }, naturalWidth: 80, naturalHeight: 40 }], appState, point: { x: -25, y: 75 } };
  const before = structuredClone(input), output = layoutPastedImages(input);
  expect(output[0]!.id).toBe(element.id); expect(output[0]!.fileId).toBe(element.fileId); expect(output[0]!.customData).toEqual(input.images[0]!.element.customData); expect(input).toEqual(before);
  expect(layoutPastedImages({ images: [], appState, point: { x: 0, y: 0 } })).toEqual([]);
  expect(nativeReviewRequired(["packages/excalidraw/components/App.tsx", "packages/element/src/positionElementsOnGrid.ts"])).toEqual(["packages/excalidraw/components/App.tsx", "packages/element/src/positionElementsOnGrid.ts"]);
});
