import { POINTER_EVENTS } from "@excalidraw/common";
import type { MagicGenerationData } from "@excalidraw/element/types";
import type { AppProps, EmbedsValidationStatus } from "@excalidraw/excalidraw/types";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import type { EmbedResolution } from "./embeds";
import {
  Scene, getDefaultAppState, isIframeElement, resolveElementRenderState,
  type AppState, type ExcalidrawElement,
} from "./upstream";

const generationSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("done"), html: z.string() }),
  z.object({ status: z.literal("error"), code: z.string().optional(), message: z.string().optional() }),
]);

const iframeSchema = z.object({
  srcDoc: z.string(), sandbox: z.string(), allow: z.string(), allowFullScreen: z.boolean(),
  title: z.string(), scrolling: z.string(), referrerPolicy: z.literal("no-referrer-when-downgrade"),
});
const pointerEventsSchema = z.enum([POINTER_EVENTS.enabled, POINTER_EVENTS.disabled]);

type GenerationHost = {
  state: AppState;
  scene: Scene;
  props: Pick<AppProps, "renderEmbeddable">;
  initializedEmbeds: Set<string>;
  magicGenerations: Map<string, MagicGenerationData>;
  embedsValidationStatus: EmbedsValidationStatus;
  getElementRenderState(element: ExcalidrawElement): ReturnType<typeof resolveElementRenderState>;
};
type SourceViews = {
  render: (this: GenerationHost) => ReactNode;
  interactive: (this: GenerationHost, element: ExcalidrawElement) => boolean;
};

let sourceViews: Promise<SourceViews> | undefined;

function loadSourceViews() {
  return sourceViews ??= import("@excalidraw/excalidraw/components/App").then(({ default: App }) => {
    const render: unknown = Reflect.get(App.prototype, "renderEmbeddables");
    const interactive: unknown = Reflect.get(App.prototype, "isIframeLikeInteractive");
    if (typeof render !== "function" || typeof interactive !== "function") {
      throw new Error("Upstream generation view methods changed");
    }
    // These private JSX methods execute against the narrow host below, without an App mount.
    return { render, interactive } as SourceViews;
  });
}

function textContent(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  return isValidElement<Record<string, unknown>>(node) ? textContent(node.props.children) : "";
}

export type PreparedGenerationDisplay = {
  id: string;
  resolution: Extract<EmbedResolution, { status: "ready" }>;
  pendingOverlay: boolean;
  pendingText: string | null;
  pendingMarkup: string | null;
  interactive: boolean;
  pointerEvents: z.infer<typeof pointerEventsSchema>;
};

/** Source status-page HTML and interaction policy. Streaming and generation ownership stay with the host. */
export async function prepareGenerationDisplay(
  element: ExcalidrawElement,
  theme: AppState["theme"],
  options: { generation?: MagicGenerationData; active?: boolean } = {},
): Promise<PreparedGenerationDisplay | null> {
  if (element.isDeleted || !isIframeElement(element)) return null;
  // Scene normalizes indices. Keep canonical metadata isolated across the lazy import.
  const isolated = structuredClone(element), generation = options.generation && structuredClone(options.generation);
  const active = options.active;
  const data: unknown = isolated.customData?.generationData ?? generation;
  if (data != null && !generationSchema.safeParse(data).success) return null;

  const views = await loadSourceViews();
  const scene = new Scene([isolated], { skipValidation: true });
  const renderedElement = scene.getNonDeletedElements()[0]!;
  const values: GenerationHost = {
    state: { ...getDefaultAppState(), theme, width: 1, height: 1, offsetLeft: 0, offsetTop: 0 },
    scene, props: {}, initializedEmbeds: new Set([isolated.id]),
    magicGenerations: new Map(generation ? [[isolated.id, generation]] : []),
    embedsValidationStatus: new Map(),
    getElementRenderState: candidate => resolveElementRenderState(candidate, scene.getNonDeletedElementsMap(), {
      elementsPendingErasure: new Set(), pendingFlowchartNodes: null,
    }),
  };
  const host = new Proxy(values, { get(target, key, receiver) {
    if (!Object.hasOwn(target, key)) throw new Error(`Unsupported upstream generation view host: ${String(key)}`);
    return Reflect.get(target, key, receiver);
  } });
  const interactive = views.interactive.call(host, renderedElement);
  if (active && interactive) values.state.activeEmbeddable = { element: renderedElement, state: "active" };

  let iframe: z.infer<typeof iframeSchema> | undefined;
  let pointerEvents: PreparedGenerationDisplay["pointerEvents"] | undefined;
  let pendingText: string | null = null;
  let pendingMarkup: string | null = null;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isValidElement<Record<string, unknown>>(node)) return;
    if (node.type === "iframe") iframe = iframeSchema.parse(node.props);
    if (node.props.className === "excalidraw__embeddable-container__inner") {
      pointerEvents = z.object({ pointerEvents: pointerEventsSchema }).parse(node.props.style).pointerEvents;
    }
    if (node.props.className === "excalidraw__embeddable__generating") {
      pendingText = textContent(node.props.children);
      pendingMarkup = renderToStaticMarkup(node);
    }
    walk(node.props.children);
  };
  walk(views.render.call(host));
  if (!iframe || !pointerEvents) throw new Error("Upstream generation iframe structure changed");
  const { srcDoc, ...attributes } = iframe;
  return {
    id: isolated.id, pendingOverlay: pendingText !== null, pendingText, pendingMarkup, interactive, pointerEvents,
    resolution: {
      status: "ready", id: isolated.id, content: { type: "document", html: srcDoc },
      intrinsicSize: { w: isolated.width, h: isolated.height },
      sandbox: { allowSameOrigin: attributes.sandbox.split(/\s+/).includes("allow-same-origin") },
      attributes,
    },
  };
}

/** One source view per current iframe, independent of camera/layout-only changes. */
export class EmbedGenerationCache {
  private readonly entries = new Map<string, { key: readonly unknown[]; display: Promise<PreparedGenerationDisplay | null> }>();

  prepare(element: ExcalidrawElement, theme: AppState["theme"], options: Parameters<typeof prepareGenerationDisplay>[2] & { localeRevision?: string } = {}) {
    const data: unknown = element.customData?.generationData ?? options.generation;
    const field = (name: string) => data && typeof data === "object" ? Reflect.get(data, name) as unknown : undefined;
    const key = [element.type, theme, options.localeRevision, element.width, element.height, element.isDeleted,
      !!options.active, data == null, field("status"), field("html"), field("code"), field("message")];
    const previous = this.entries.get(element.id);
    if (previous && previous.key.every((value, index) => value === key[index])) return previous.display;
    const display = prepareGenerationDisplay(element, theme, options);
    this.entries.set(element.id, { key, display });
    return display;
  }

  retain(elements: readonly ExcalidrawElement[]) {
    if (!this.entries.size) return;
    const ids = new Set(elements.filter(element => !element.isDeleted && isIframeElement(element)).map(element => element.id));
    for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id);
  }
}
