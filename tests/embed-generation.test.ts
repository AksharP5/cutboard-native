import { expect, test } from "bun:test";
import type { MagicGenerationData } from "@excalidraw/element/types";
import type { AppProps, EmbedsValidationStatus } from "@excalidraw/excalidraw/types";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EmbedGenerationCache, prepareGenerationDisplay } from "../engine/embed-generation";
import { resolveEmbed } from "../engine/embeds";
import {
  Scene, getDefaultAppState, newElement, newIframeElement, resolveElementRenderState,
  type AppState, type ExcalidrawElement,
} from "../engine/upstream";

const iframe = (generationData?: MagicGenerationData) => newIframeElement({
  type: "iframe", x: -2000.25, y: 3000.5, width: 320, height: 240,
  customData: { generationData, retained: { foreign: true } },
});

async function sourceView(element: ExcalidrawElement, theme: AppState["theme"], generation?: MagicGenerationData, active = false) {
  const { default: App } = await import("@excalidraw/excalidraw/components/App");
  const scene = new Scene([structuredClone(element)], { skipValidation: true });
  const rendered = scene.getNonDeletedElements()[0]!;
  const host = {
    state: {
      ...getDefaultAppState(), theme, width: 640, height: 480, offsetLeft: 0, offsetTop: 0,
      activeEmbeddable: active ? { element: rendered, state: "active" as const } : null,
    },
    scene, props: {} as Pick<AppProps, "renderEmbeddable">,
    initializedEmbeds: new Set([element.id]),
    magicGenerations: new Map(generation ? [[element.id, generation]] : []),
    embedsValidationStatus: new Map() as EmbedsValidationStatus,
    getElementRenderState: (candidate: ExcalidrawElement) => resolveElementRenderState(candidate, scene.getNonDeletedElementsMap(), {
      elementsPendingErasure: new Set(), pendingFlowchartNodes: null,
    }),
  };
  const render = Reflect.get(App.prototype, "renderEmbeddables") as (this: typeof host) => ReactNode;
  const interactive = Reflect.get(App.prototype, "isIframeLikeInteractive") as (this: typeof host, element: ExcalidrawElement) => boolean;
  let result: Record<string, unknown> | undefined, pointerEvents: unknown, pendingText: string | null = null;
  let pendingMarkup: string | null = null;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (node.type === "iframe") result = node.props;
    if (node.props.className === "excalidraw__embeddable-container__inner") {
      pointerEvents = Reflect.get(node.props.style as object, "pointerEvents");
    }
    if (node.props.className === "excalidraw__embeddable__generating") {
      pendingMarkup = renderToStaticMarkup(node);
      pendingText = (Array.isArray(node.props.children) ? node.props.children : [node.props.children])
        .filter((child): child is string => typeof child === "string").join("");
    }
    walk(node.props.children);
  };
  walk(render.call(host));
  if (!result) throw new Error("Source produced no iframe");
  const { title, sandbox, allow, allowFullScreen, referrerPolicy, scrolling } = result;
  return {
    html: result.srcDoc, attributes: { title, sandbox, allow, allowFullScreen, referrerPolicy, scrolling },
    pendingText, pendingMarkup, pointerEvents, interactive: interactive.call(host, rendered),
  };
}

test("pending generation displays the exact source incremental shell and label without enabling interaction", async () => {
  const imported = iframe({ status: "pending" }), runtime = iframe();
  const before = structuredClone([imported, runtime]);
  const first = await prepareGenerationDisplay(imported, "light", { active: true });
  const second = await prepareGenerationDisplay(runtime, "dark", { generation: { status: "pending" }, active: true });
  if (!first || !second) throw new Error("Expected pending source views");
  const expected = await sourceView(imported, "light");
  expect(first).toMatchObject({ pendingOverlay: true, pendingText: "Generating…", interactive: false, pointerEvents: "none" });
  expect(expected.html).toEqual(first?.resolution.content.html);
  expect(expected.attributes).toEqual(first?.resolution.attributes);
  expect(second?.resolution.content).toEqual(first?.resolution.content);
  expect(second?.pendingText).toBe(expected.pendingText);
  expect(first.pendingMarkup).toBe(expected.pendingMarkup);
  expect(first.pendingMarkup).toContain('<circle cx="50" cy="50" r="46"');
  expect(second?.resolution.sandbox.allowSameOrigin).toBe(false);
  expect(first?.resolution.content.html).toContain('data.type !== "excalidraw:diagramToCode:partial"');
  expect(first?.resolution.content.html).toContain("document.write(data.html.slice(writtenLength))");
  expect([imported, runtime]).toEqual(before);
  expect(resolveEmbed(imported, "light")).toMatchObject({ status: "pending" });
  expect(resolveEmbed(runtime, "dark")).toMatchObject({ status: "unavailable", reason: "missing-generation" });
});

test("terminal and missing generation views preserve actual source HTML, permissions and active pointer policy", async () => {
  const cases: (MagicGenerationData | undefined)[] = [
    { status: "error", code: "ERR_PROVIDER", message: "Provider <em>unavailable</em>" },
    { status: "error", code: "ERR_GENERATION_INTERRUPTED" },
    { status: "error", code: "ERR_PROVIDER", message: "" },
    undefined,
    { status: "done", html: "<!doctype html><html><body>Completed</body></html>" },
    { status: "done", html: "" },
  ];
  for (const generation of cases) for (const theme of ["light", "dark"] as const) {
    const element = iframe(generation), before = structuredClone(element);
    const display = await prepareGenerationDisplay(element, theme, { active: true });
    if (!display) throw new Error("Expected terminal source view");
    const expected = await sourceView(element, theme, undefined, true);
    expect(expected.html).toEqual(display?.resolution.content.html);
    expect(expected.attributes).toEqual(display?.resolution.attributes);
    expect(display).toMatchObject({ pendingOverlay: false, pendingText: null, interactive: expected.interactive, pointerEvents: expected.pointerEvents });
    expect(display?.resolution.intrinsicSize).toEqual({ w: element.width, h: element.height });
    expect(display?.resolution.attributes.sandbox).not.toContain("allow-same-origin");
    expect(element).toEqual(before);
    expect(JSON.parse(JSON.stringify(display))).toEqual(display);
  }
});

test("canonical generation takes precedence over runtime state and preparation never changes synchronous resolution", async () => {
  const html = "<html><body>Saved canonical content</body></html>";
  const done = iframe({ status: "done", html }), pending = iframe({ status: "pending" });
  const runtime: MagicGenerationData = { status: "error", code: "ERR_RUNTIME", message: "Transient failure" };
  const before = structuredClone([done, pending, runtime]);
  const resolved = resolveEmbed(done, "light");
  if (resolved.status !== "ready") throw new Error("Expected completed generation");
  const completed = await prepareGenerationDisplay(done, "light", { generation: runtime });
  const loading = await prepareGenerationDisplay(pending, "light", { generation: { status: "done", html } });
  const runtimeError = await prepareGenerationDisplay(iframe(), "light", { generation: runtime });
  expect(completed?.resolution).toEqual(resolved);
  expect(completed?.pointerEvents).toBe("none");
  expect(loading).toMatchObject({ pendingOverlay: true, interactive: false });
  expect(runtimeError?.resolution.content.html).toContain("Transient failure");
  expect(runtimeError?.interactive).toBe(true);
  expect(resolveEmbed(done, "light")).toEqual(resolved);
  expect([done, pending, runtime]).toEqual(before);
});

test("deleted, unrelated and malformed elements expose no prepared generation document", async () => {
  const invalidHtml = iframe(), invalidStatus = iframe();
  Reflect.set(invalidHtml.customData!, "generationData", { status: "done", html: 42 });
  Reflect.set(invalidStatus.customData!, "generationData", { status: "other" });
  const elements: ExcalidrawElement[] = [
    { ...iframe({ status: "pending" }), isDeleted: true },
    newElement({ type: "rectangle", x: 0, y: 0, width: 10, height: 10 }),
    invalidHtml, invalidStatus,
  ];
  const before = structuredClone(elements);
  for (const element of elements) expect(await prepareGenerationDisplay(element, "light")).toBeNull();
  expect(elements).toEqual(before);
});

test("prepared source cache ignores camera geometry, observes content/theme/locale, and releases removed iframe entries", async () => {
  const cache = new EmbedGenerationCache(), element = iframe({ status: "error", code: "ERR_PROVIDER", message: "First error" });
  const options = { localeRevision: "en" };
  const initial = cache.prepare(element, "light", options);
  const moved = { ...element, x: 100, y: 200, version: element.version + 1, angle: element.angle };
  expect(cache.prepare(moved, "light", options)).toBe(initial);
  expect(cache.prepare(structuredClone(moved), "light", options)).toBe(initial);
  Reflect.set(element.customData!.generationData!, "message", "Second error");
  const changed = cache.prepare(element, "light", options);
  expect(changed).not.toBe(initial);
  expect((await changed)?.resolution.content.html).toContain("Second error");
  const dark = cache.prepare(element, "dark", options);
  expect(dark).not.toBe(changed);
  const localized = cache.prepare(element, "dark", { localeRevision: "fr" });
  expect(localized).not.toBe(dark);
  expect(cache.prepare(element, "dark", { localeRevision: "fr" })).toBe(localized);
  const resized = cache.prepare({ ...element, width: 640 }, "dark", { localeRevision: "fr" });
  expect(resized).not.toBe(localized);
  expect((await resized)?.resolution.intrinsicSize.w).toBe(640);
  const active = cache.prepare({ ...element, width: 640 }, "dark", { localeRevision: "fr", active: true });
  expect((await active)?.pointerEvents).toBe("all");
  cache.retain([{ ...element, isDeleted: true }]);
  expect(cache.prepare({ ...element, width: 640 }, "dark", { localeRevision: "fr", active: true })).not.toBe(active);
});
