/** Runs inside Chromium for `render-pixels.ts`: upstream's renderer on the canvas it is written for. */
import { arrayToMap, getFontString } from "@excalidraw/common";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { startLinkImgDecoding } from "@excalidraw/excalidraw/components/hyperlink/helpers";
import { isElementInViewport, updateImageCache } from "@excalidraw/element";
import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";
import { rough } from "@excalidraw/sloppy";

const draw = ({ doc, view }: any, imageCache: any) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(view.width * view.dpr);
  canvas.height = Math.floor(view.height * view.dpr);
  const appState: any = {
    ...getDefaultAppState(), theme: view.theme, zoom: { value: view.zoom }, scrollX: view.scrollX, scrollY: view.scrollY, width: view.width,
    height: view.height, offsetLeft: 0, offsetTop: 0, viewBackgroundColor: view.background, gridModeEnabled: view.grid,
  };
  const map: any = arrayToMap(doc.elements);
  renderStaticScene({
    canvas, rc: rough.canvas(canvas), elementsMap: map, allElementsMap: map,
    visibleElements: doc.elements.filter((e: any) => isElementInViewport(e, view.width, view.height, appState, map)),
    scale: view.dpr, appState,
    renderConfig: {
      canvasBackgroundColor: view.background, scale: view.dpr, imageCache, renderGrid: view.grid, isExporting: false,
      embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: view.theme,
    },
  } as any);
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
