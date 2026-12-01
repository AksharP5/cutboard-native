import { getStrokeWidthByKey, normalizeEOL, normalizeLink, sceneCoordsToViewportCoords, type StylesPanelMode } from "@excalidraw/common";
import { isMaybeMermaidDefinition } from "@excalidraw/excalidraw/mermaid";
import { parseSafeSvg } from "./assets";
import { prepareImageFile } from "./image-normalization";
import { parseDocument } from "./files";
import { parseMermaidElements } from "./mermaid";
import { parseChartPaste } from "./charts";
import { Scene, convertToExcalidrawElements, embeddableURLValidator, getEmbedLink, getFrameChildrenInsertionIndex, isTextElement, maybeParseEmbedSrc, nativeFonts, renderEnvironment, type AppState, type ExcalidrawElement } from "./upstream";
import { AppClipboard } from "@excalidraw/excalidraw/components/App.clipboard";
import { AppText } from "@excalidraw/excalidraw/components/App.text";
import type { AppViewport } from "@excalidraw/excalidraw/components/App.viewport";

/** Prepare outside document mutation; the caller inserts the result in one transaction. */
export async function prepareClipboardPaste(input: { text: string; plain?: boolean }) {
  const plain = input.plain ?? false, warnings: string[] = [];
  const { parseClipboard } = await import("@excalidraw/excalidraw/clipboard");
  // The native clipboard already supplies text bytes, without a browser event or DOM.
  const transfer: Parameters<typeof parseClipboard>[0] = Object.assign([], {
    findByType: () => null,
    getData: () => input.text,
    getFiles: () => [],
  });
  const data = await parseClipboard(transfer, plain);
  if (data.errorMessage) throw new Error(data.errorMessage);
  if (data.elements) {
    const elements = data.programmaticAPI
      ? convertToExcalidrawElements(data.elements as Parameters<typeof convertToExcalidrawElements>[0], { renderEnvironment: renderEnvironment() })
      : data.elements;
    const document = parseDocument({ type: "excalidraw", elements, files: data.files ?? {} });
    return { kind: "elements" as const, elements: document.elements, files: document.files, retainSeed: plain, warnings };
  }
  const text = data.text ?? "";
  if (!plain) {
    const spreadsheet = parseChartPaste(text);
    if (spreadsheet.ok) return { kind: "chart" as const, text, data: spreadsheet.data, chartTypes: spreadsheet.chartTypes, warnings };
  }
  if (!plain && text.startsWith("<svg") && text.endsWith("</svg>")) {
    parseSafeSvg(Buffer.from(text));
    return { kind: "image" as const, image: await prepareImageFile(new File([text], "clipboard.svg", { type: "image/svg+xml" })), warnings };
  }
  if (!plain && isMaybeMermaidDefinition(text)) {
    try {
      const diagram = await parseMermaidElements(text);
      return { kind: "elements" as const, elements: diagram.elements, files: diagram.files, retainSeed: false, warnings };
    } catch (error) {
      // Upstream deliberately falls back to text when a Mermaid candidate cannot parse.
      warnings.push(`Pasted Mermaid definition could not be converted: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!plain) {
    const lines = normalizeEOL(text).split(/\n+/).map(line => line.trim()).filter(Boolean).filter(line =>
      !/^<script\b[^>]*>\s*<\/script\b[^>]*>\s*$/i.test(line) || maybeParseEmbedSrc(line) !== line,
    );
    const links = lines.map(line => maybeParseEmbedSrc(line)).flatMap(link => {
      if (!embeddableURLValidator(link, undefined) || !(/^(http|https):\/\/[^\s/$.?#].[^\s]*$/.test(link) || getEmbedLink(link)?.type === "video")) return [];
      const embed = getEmbedLink(link);
      if (embed?.error) warnings.push(embed.error.message);
      return embed ? [{ link: normalizeLink(link), width: embed.intrinsicSize.w, height: embed.intrinsicSize.h, type: embed.type }] : [];
    });
    if (links.length && links.length === lines.length) return { kind: "embeddables" as const, links, warnings };
  }
  return { kind: "text" as const, text, plain, warnings };
}

export type PreparedClipboardPaste = Awaited<ReturnType<typeof prepareClipboardPaste>>;

type ClipboardHost = ConstructorParameters<typeof AppClipboard>[0];
type TextPasteContext = {
  text: string;
  plain?: boolean;
  point: { x: number; y: number };
  appState: AppState;
  elements: readonly ExcalidrawElement[];
  viewport: Pick<AppViewport, "getSideInsets" | "getSideUIRect">;
  frameAt: (point: { x: number; y: number }, scene: Scene) => ReturnType<ClipboardHost["getTopLayerFrameAtSceneCoords"]>;
  stylesPanelMode?: StylesPanelMode;
  defaultUIEnabled?: boolean;
};

/** Run upstream text layout on an isolated scene; native hosts supply measured UI and frame hits. */
export function layoutClipboardText(input: TextPasteContext) {
  const originalIds = new Set(input.elements.map(element => element.id));
  const scene = new Scene(structuredClone(input.elements));
  let state = { ...input.appState }, captureRequested = false;
  const toasts: Parameters<ClipboardHost["setToast"]>[0][] = [];
  const cursor = sceneCoordsToViewportCoords({ sceneX: input.point.x, sceneY: input.point.y }, state);
  const values: Record<string, unknown> = {
    scene, fonts: nativeFonts,
    renderEnvironment: renderEnvironment(),
    viewport: { getSideInsets: input.viewport.getSideInsets, getSideUIRect: input.viewport.getSideUIRect, lastPosition: { x: cursor.x, y: cursor.y } },
    editorInterface: { formFactor: "desktop" },
    isDefaultUIEnabled: () => input.defaultUIEnabled ?? true,
    getCurrentItemStrokeWidth: (type: ExcalidrawElement["type"]) => getStrokeWidthByKey(type, state.currentItemStrokeWidthKey),
    getTopLayerFrameAtSceneCoords: (point: { x: number; y: number }) => input.frameAt(point, scene),
    insertNewElements: (elements: readonly ExcalidrawElement[]) => {
      for (const element of elements) scene.insertElementsAtIndex([element], element.frameId ? getFrameChildrenInsertionIndex(scene.getElementsIncludingDeleted(), element.frameId) : null);
    },
    setState: (update: Partial<AppState>) => { state = { ...state, ...update }; },
    setToast: (toast: Parameters<ClipboardHost["setToast"]>[0]) => { toasts.push(toast); },
    store: { scheduleCapture: () => { captureRequested = true; } },
  };
  Object.defineProperty(values, "state", { get: () => state });
  const host = new Proxy(values, {
    get(target, property) {
      if (typeof property === "string" && Object.hasOwn(target, property)) return Reflect.get(target, property);
      throw new Error(`Upstream text paste requires a new native host property: ${String(property)}`);
    },
  }) as unknown as ConstructorParameters<typeof AppClipboard>[0];
  values.text = new AppText(host, { getContainer: () => null, getStylesPanelMode: () => input.stylesPanelMode ?? "full" });
  const clipboard = new AppClipboard(host, { getContainer: () => null });
  const layout: unknown = Reflect.get(clipboard, "addTextFromPaste");
  if (typeof layout !== "function") throw new Error("The upstream text-paste entry point changed.");
  const addText = layout as (text: string, plain: boolean) => void;
  addText.call(clipboard, input.text, input.plain ?? false);
  return {
    elements: scene.getElementsIncludingDeleted().filter(element => !originalIds.has(element.id)).filter(isTextElement),
    selectedElementIds: state.selectedElementIds,
    captureRequested,
    toasts,
  };
}
