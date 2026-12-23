/** Runs inside Chromium for `render-pixels.ts`: upstream's renderer on the canvas it is written for. */
import { arrayToMap, getFontString } from "@excalidraw/common";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { renderInteractiveScene } from "@excalidraw/excalidraw/renderer/interactiveScene";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { startLinkImgDecoding } from "@excalidraw/excalidraw/components/hyperlink/helpers";
import { isElementInViewport, updateImageCache } from "@excalidraw/element";
import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";
import { setFeatureFlag } from "@excalidraw/common";
import { rough } from "@excalidraw/sloppy";

/** What the editor's state is upstream for the `overlay` of a case; `read_view` in the tests is its counterpart. */
const overlayState = (o: any, map: Map<string, any>) => {
  const record = (ids: string[] = []) => Object.fromEntries(ids.map((id) => [id, true]));
  const line = o.line && {
    elementId: o.line.id, isEditing: !!o.line.editing, isDragging: !!o.line.dragging, hoverPointIndex: o.line.hover ?? -1,
    segmentMidPointHoveredCoords: o.line.midPoint ?? null, selectedPointsIndices: o.line.points ?? null, hoveredFocusPointBinding: o.line.focus ?? null,
    draggedFocusPointBinding: null,
  };
  const hover = o.textHover && {
    elementId: o.textHover.id, type: ["text", "container"].includes(o.textHover.kind) ? o.textHover.kind : "arrow", anchor: o.textHover.kind,
  };
  return {
    selectedElementIds: record(o.selected), selectedGroupIds: record(o.groups), editingGroupId: o.editingGroup ?? null, isRotating: !!o.rotating,
    viewModeEnabled: !!o.viewMode, zenModeEnabled: !!o.zen, croppingElementId: o.cropping ?? null, isCropping: !!o.isCropping,
    editingTextElement: map.get(o.editingText) ?? null, frameToHighlight: map.get(o.frame) ?? null, activeLockedId: o.locked ?? null,
    elementsToHighlight: o.highlighted?.map((id: string) => map.get(id)) ?? null, selectionElement: o.marquee ?? null, selectedLinearElement: line ?? null,
    suggestedBinding: o.binding ? { element: map.get(o.binding.id), midPoint: o.binding.midPoint, inside: !!o.binding.inside } : null,
    ...(o.elbow ? { activeTool: { type: "arrow" }, currentItemArrowType: "elbow" } : {}), textToolHover: hover ?? null,
    searchMatches: o.matches ? { focusedId: null, matches: o.matches.map((m: any) => ({ ...m, matchedLines: m.lines })) } : null,
    snapLines: o.snapLines ?? [],
  };
};

const drawOverlay = (o: any, canvas: HTMLCanvasElement, view: any, appState: any, map: any, visibleElements: any[]) => {
  const over = document.createElement("canvas");
  over.width = canvas.width;
  over.height = canvas.height;
  setFeatureFlag("COMPLEX_BINDINGS" as any, (o.countdown !== undefined) as any);
  const app = {
    ownerDocument: document, state: { ...appState, bindMode: "orbit" }, bindModeHandler: o.countdown === undefined ? null : 1,
    lastPointerMoveCoords: o.pointer ? { x: o.pointer[0], y: o.pointer[1] } : null, lastPointerMoveEvent: { shiftKey: !!o.shift },
    remoteTransforms: { show: () => ({ elements: new Map(), offsets: new Map() }), isAnimating: () => false },
    remoteCursors: { frame: () => ({ cursors: new Map(), moving: false }) },
    ellipseArc: { draggedSide: o.swept ? { side: "end", elementId: o.swept } : null, unit: o.unit ?? "percent" },
  };
  renderInteractiveScene({
    app, canvas: over, elementsMap: map, allElementsMap: map, visibleElements, scale: view.dpr, appState, deltaTime: 0,
    selectedElements: [...map.values()].filter((e: any) => appState.selectedElementIds[e.id]),
    renderConfig: { remoteSelectedElementIds: new Map(), selectionColor: view.theme === "dark" ? "#b4b0ff" : "#6965db", renderScrollbars: true },
    editorInterface: { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false }, isTouchScreen: false },
    animationState: { bindingHighlight: o.countdown === undefined ? undefined : { runtime: o.countdown } }, callback: () => {},
  } as any);
  canvas.getContext("2d")!.resetTransform();
  canvas.getContext("2d")!.drawImage(over, 0, 0);
};

const draw = ({ doc, view }: any, imageCache: any) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(view.width * view.dpr);
  canvas.height = Math.floor(view.height * view.dpr);
  const map: any = arrayToMap(doc.elements);
  const appState: any = {
    ...getDefaultAppState(), ...(view.overlay ? overlayState(view.overlay, map) : {}), theme: view.theme, zoom: { value: view.zoom }, scrollX: view.scrollX, scrollY: view.scrollY, width: view.width,
    height: view.height, offsetLeft: 0, offsetTop: 0, viewBackgroundColor: view.background, gridModeEnabled: view.grid,
  };
  // What is being typed is drawn by the text editor.
  const shown: any = arrayToMap(doc.elements.filter((e: any) => e.id !== view.overlay?.editingText));
  const visibleElements = [...shown.values()].filter((e: any) => isElementInViewport(e, view.width, view.height, appState, map));
  renderStaticScene({
    canvas, rc: rough.canvas(canvas), elementsMap: shown, allElementsMap: map, visibleElements,
    scale: view.dpr, appState,
    renderConfig: {
      canvasBackgroundColor: view.background, scale: view.dpr, imageCache, renderGrid: view.grid, isExporting: false,
      embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: view.theme,
    },
  } as any);
  if (view.overlay) drawOverlay(view.overlay, canvas, view, appState, map, visibleElements as any[]);
  return canvas;
};

Reflect.set(globalThis, "drawCases", async (cases: any[]) => {
  await startLinkImgDecoding(getRenderEnvironment());
  const out: string[] = [];
  for (const c of cases) {
    for (const e of c.doc.elements) if (e.type === "text") await document.fonts.load(getFontString(e), e.text);
    await document.fonts.load("20px Helvetica", "a");
    const imageCache = new Map();
    await updateImageCache({ fileIds: Object.keys(c.doc.files), files: c.doc.files, imageCache } as any);
    // The first pass starts loading placeholder icons, which only the second can draw.
    draw(c, imageCache);
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const e of c.doc.elements) e.versionNonce++;
    c.doc.elements = c.doc.elements.map((e: any) => ({ ...e }));
    out.push(draw(c, imageCache).toDataURL("image/png").slice(22));
  }
  return out;
});
