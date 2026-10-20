import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { HintViewer } from "@excalidraw/excalidraw/components/HintViewer";
import type { AppState, Scene } from "./upstream";

/** Render upstream's contextual hints as native text, without a DOM host. */
export function nativeHints(state: AppState, scene: Scene, altHeld = false) {
  if (!state.showHints || state.viewModeEnabled || state.zenModeEnabled) return "";
  const app = {
    state, scene, props: { gridModeEnabled: undefined },
    modifiers: { useHeld: () => altHeld },
    getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null,
  };
  const props = {
    appState: state, isMobile: false, app,
    editorInterface: { formFactor: "desktop", canFitSidebar: true, userAgent: { isMobileDevice: false, isTouchScreen: false } },
  } as unknown as Parameters<typeof HintViewer>[0];
  const markup = renderToStaticMarkup(createElement(HintViewer, props));
  return parseHTML(`<!doctype html><html><body>${markup}</body></html>`).document.body.textContent ?? "";
}
