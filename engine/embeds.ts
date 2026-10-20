import { toValidURL } from "@excalidraw/common";
import {
  embeddableURLValidator, getEmbedLink, maybeParseEmbedSrc,
  type AppState, type ExcalidrawElement,
} from "./upstream";

type SourceEmbed = NonNullable<ReturnType<typeof getEmbedLink>>;

function ready(id: string, source: SourceEmbed, theme: AppState["theme"]) {
  const allowSameOrigin = source.sandbox.allowSameOrigin ?? false;
  return {
    status: "ready" as const,
    id,
    content: source.type === "document"
      ? { type: "document" as const, html: source.srcdoc(theme) }
      : { type: source.type, link: source.link },
    intrinsicSize: { ...source.intrinsicSize },
    sandbox: { allowSameOrigin },
    attributes: {
      title: "Excalidraw Embedded Content",
      sandbox: `${allowSameOrigin ? "allow-same-origin" : ""} allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-downloads`,
      allow: "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture",
      allowFullScreen: true,
      referrerPolicy: "no-referrer-when-downgrade",
      scrolling: "no",
    } as const,
    ...(source.error ? { warning: source.error.message } : {}),
  };
}

/** Resolve content only. Activation, focus and browser state belong to its local host. */
export function resolveEmbed(element: ExcalidrawElement, theme: AppState["theme"]) {
  const { id } = element;
  if (element.isDeleted) return { status: "unavailable", id, reason: "deleted", message: "This element was deleted" } as const;
  if (element.type === "iframe") {
    // customData survives file restoration, including records from other hosts.
    const data: unknown = element.customData?.generationData;
    if (!data || typeof data !== "object" || !("status" in data)) {
      return { status: "unavailable", id, reason: "missing-generation", message: "No generation data" } as const;
    }
    if (data.status === "pending") return { status: "pending", id } as const;
    if (data.status === "error") {
      const message = "code" in data && data.code === "ERR_GENERATION_INTERRUPTED"
        ? "Generation was interrupted"
        : "message" in data && typeof data.message === "string" && data.message ? data.message : "Generation failed";
      return { status: "unavailable", id, reason: "failed", message } as const;
    }
    if (data.status !== "done" || !("html" in data) || typeof data.html !== "string") {
      return { status: "unavailable", id, reason: "invalid-generation", message: "Invalid generation data" } as const;
    }
    const html = data.html;
    if (!html.trim()) return { status: "unavailable", id, reason: "empty-html", message: "No generated HTML" } as const;
    return ready(id, {
      type: "document", srcdoc: () => html,
      intrinsicSize: { w: element.width, h: element.height }, sandbox: { allowSameOrigin: false },
    }, theme);
  }
  if (element.type !== "embeddable") return { status: "unavailable", id, reason: "not-embed", message: "This element has no embedded content" } as const;
  const link = maybeParseEmbedSrc(element.link?.trim() ?? "");
  if (!link) return { status: "unavailable", id, reason: "missing-link", message: "No embed link" } as const;
  if (!embeddableURLValidator(link, undefined)) {
    return { status: "unavailable", id, reason: "unapproved", message: "Upstream does not allow embedding this link" } as const;
  }
  const source = getEmbedLink(toValidURL(link));
  if (!source) return { status: "unavailable", id, reason: "missing-link", message: "No embed content" } as const;
  return ready(id, source, theme);
}

export type EmbedResolution = ReturnType<typeof resolveEmbed>;
