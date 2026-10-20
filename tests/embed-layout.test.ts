import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DEFAULT_REDUCED_GLOBAL_ALPHA, ROUNDNESS, arrayToMap, sceneCoordsToViewportCoords, toBrandedType } from "@excalidraw/common";
import { clamp } from "@excalidraw/math";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import { layoutEmbeds } from "../engine/embed-layout";
import { resolveEmbed } from "../engine/embeds";
import {
  getCornerRadius, getDefaultAppState, getNonDeletedElements, getRenderElementWithPositionOverride,
  isElementInViewport, newElement, newEmbeddableElement, newFrameElement, newIframeElement,
  resolveElementRenderState, type AppState,
} from "../engine/upstream";

function state(zoom = 1, patch: Partial<AppState> = {}): AppState {
  return {
    ...getDefaultAppState(), width: 640, height: 480, offsetLeft: 37, offsetTop: 19,
    zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) }, ...patch,
  };
}
const video = (x = 100.2, y = 120.3) => newEmbeddableElement({ type: "embeddable", x, y, width: 320, height: 180, link: "https://youtu.be/dQw4w9WgXcQ", strokeWidth: 3, roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS, value: 20 } });
const generated = () => newIframeElement({ type: "iframe", x: 10, y: 20, width: 300, height: 200, customData: { generationData: { status: "done", html: "<p>Local content</p>" } } });

test("embed plans preserve raw source DOM projection, rotated viewport visibility, scene order and unclipped frame children", () => {
  const frame = newFrameElement({ x: 5000, y: 5000, width: 200, height: 200, opacity: 50 });
  const rotated = { ...video(-160, 50), width: 100, height: 300, angle: toBrandedType<ReturnType<typeof video>["angle"]>(Math.PI / 2), frameId: frame.id, opacity: 80 };
  const hidden = video(10_000, 10_000), html = generated();
  const ordinary = newElement({ type: "rectangle", x: 20, y: 20, width: 40, height: 30 });
  const elements = [frame, rotated, ordinary, hidden, html], before = structuredClone(elements);
  const appState = state(1, { scrollX: 0.123, scrollY: -0.456 });
  const plans = layoutEmbeds(elements, appState), map = arrayToMap(getNonDeletedElements(elements));
  expect(plans.map(plan => plan.id)).toEqual([rotated.id, hidden.id, html.id]);
  for (const element of [rotated, hidden, html]) {
    const plan = plans.find(value => value.id === element.id)!;
    const renderState = resolveElementRenderState(element, map, { elementsPendingErasure: new Set(), pendingFlowchartNodes: null });
    const position = sceneCoordsToViewportCoords({ sceneX: element.x, sceneY: element.y }, appState);
    expect([plan.x, plan.y]).toEqual([
      position.x + renderState.offset.x * appState.zoom.value - appState.offsetLeft,
      position.y + renderState.offset.y * appState.zoom.value - appState.offsetTop,
    ]);
    expect(plan.visible).toBe(isElementInViewport(getRenderElementWithPositionOverride(element, renderState.offset), appState.width, appState.height, appState, map));
    expect([plan.width, plan.height, plan.angle, plan.strokeWidth]).toEqual([element.width, element.height, element.angle, element.strokeWidth]);
    expect(plan.cornerRadius).toBe(getCornerRadius(Math.min(element.width, element.height), element));
    expect(plan).not.toHaveProperty("frameClip");
  }
  expect(plans[0]!.visible).toBe(true);
  expect(plans[1]!.visible).toBe(false);
  expect(plans[0]!.opacity).toBe(0.4);
  const snappedState = snapScrollToDevicePixels(appState, 1.5);
  const snappedPosition = sceneCoordsToViewportCoords({ sceneX: rotated.x, sceneY: rotated.y }, snappedState);
  expect(plans[0]!.x).not.toBe(snappedPosition.x - appState.offsetLeft);
  expect(elements).toEqual(before);
});

test("source opacity multiplies element, frame, erasure and element-link overlay reduction without changing canonical styles", () => {
  const frame = newFrameElement({ x: 0, y: 0, width: 600, height: 400, opacity: 50 });
  const element = { ...video(), frameId: frame.id, opacity: 60, locked: true };
  const elements = [element, frame], before = structuredClone(elements), map = arrayToMap(elements);
  const appState = state(1, { openDialog: { name: "elementLinkSelector", sourceElementId: element.id }, selectedElementIds: { [element.id]: true } });
  for (const pending of [new Set<string>(), new Set([element.id]), new Set([frame.id])]) {
    const [plan] = layoutEmbeds(elements, appState, { elementsPendingErasure: pending });
    const expected = resolveElementRenderState(element, map, { elementsPendingErasure: pending, pendingFlowchartNodes: null });
    expect(plan!.opacity).toBe(expected.opacity * DEFAULT_REDUCED_GLOBAL_ALPHA);
    expect(plan!.locked).toBe(true);
    expect(plan!.resolution.status).toBe("ready");
  }
  expect(layoutEmbeds(elements, state())[0]!.opacity).toBe(0.3);
  expect(elements).toEqual(before);
});

test("video viewport scaling follows source caps while generic and themed HTML keep their intrinsic viewport", () => {
  const movie = video(), generic = { ...video(), id: "generic", link: "https://www.figma.com/design/abc/Document" };
  const social = { ...video(), id: "social", link: "https://x.com/excalidraw/status/1234567890" }, html = generated();
  const elements = [movie, generic, social, html];
  for (const zoom of [0.25, 0.75, 1, 4, 8]) {
    const appState = state(zoom, { theme: "dark" }), plans = layoutEmbeds(elements, appState);
    expect(plans[0]!.viewportScale).toBe(clamp(zoom, 0.75, 4));
    for (const plan of plans.slice(1)) expect(plan.viewportScale).toBe(1);
    for (const [index, plan] of plans.entries()) {
      const resolution = resolveEmbed(elements[index]!, appState.theme);
      if (resolution.status !== "ready") throw new Error("Expected source content");
      expect(plan.zoom).toBe(appState.zoom.value);
      expect(plan.resolution).toEqual(resolution);
    }
  }
  const light = layoutEmbeds(elements, state())[2]!.resolution.content;
  const dark = layoutEmbeds(elements, state(1, { theme: "dark" }))[2]!.resolution.content;
  expect(light.type).toBe("document"); expect(dark.type).toBe("document");
  expect(light).not.toEqual(dark);
  const source = readFileSync(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url), "utf8");
  expect(source.match(/const MAX_EMBEDDABLE_VIEWPORT_SCALE = ([\d.]+);/)?.[1]).toBe("4");
  expect(source).toContain("shouldScaleEmbeddableViewport ? scale : 1,");
  expect(source).toContain("0.75,\n            MAX_EMBEDDABLE_VIEWPORT_SCALE,");
});

test("plans omit deleted, unapproved, missing, pending and failed content while retaining ready offscreen HTML", () => {
  const ready = { ...generated(), x: 10_000 }, beforeReady = structuredClone(ready);
  const elements = [
    { ...video(), isDeleted: true }, { ...video(), link: "https://unlisted.example/page" }, { ...video(), link: null },
    newIframeElement({ type: "iframe", x: 0, y: 0, customData: { generationData: { status: "pending" } } }),
    newIframeElement({ type: "iframe", x: 0, y: 0, customData: { generationData: { status: "error", code: "ERR_PROVIDER" } } }),
    newIframeElement({ type: "iframe", x: 0, y: 0 }), ready,
  ];
  const before = structuredClone(elements), [plan] = layoutEmbeds(elements, state());
  expect(plan?.id).toBe(ready.id);
  expect(layoutEmbeds(elements, state())).toHaveLength(1);
  expect(plan!.visible).toBe(false);
  const resolution = resolveEmbed(ready, "light");
  if (resolution.status !== "ready") throw new Error("Expected saved content");
  expect(plan!.resolution).toEqual(resolution);
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  expect(ready).toEqual(beforeReady); expect(elements).toEqual(before);
});
