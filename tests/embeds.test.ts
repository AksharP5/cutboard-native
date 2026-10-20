import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { toValidURL } from "@excalidraw/common";
import { resolveEmbed } from "../engine/embeds";
import {
  embeddableURLValidator, getEmbedLink, maybeParseEmbedSrc,
  newElement, newEmbeddableElement, newIframeElement,
} from "../engine/upstream";

const embed = (link: string) => newEmbeddableElement({ type: "embeddable", x: 10, y: 20, width: 400, height: 300, link });
const iframe = (generationData?: unknown) => newIframeElement({
  type: "iframe", x: 10, y: 20, width: 320, height: 240,
  customData: { generationData, retained: { application: "other" } },
});

test("provider URLs and embed markup resolve through actual source helpers without mutating canonical elements", () => {
  const links = [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://vimeo.com/76979871",
    "https://drive.google.com/file/d/abc_123/view?resourcekey=resource_key&t=90",
    "https://www.figma.com/design/abc/Document",
    "https://www.instagram.com/p/BsOGulcndj-/",
    "https://val.town/v/example.demo",
    '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>',
  ];
  for (const link of links) {
    const element = embed(link), before = structuredClone(element);
    const parsed = maybeParseEmbedSrc(link);
    expect(embeddableURLValidator(parsed, undefined)).toBe(true);
    const expected = getEmbedLink(toValidURL(parsed))!, actual = resolveEmbed(element, "light");
    expect(actual.status).toBe("ready");
    if (actual.status !== "ready" || expected.type === "document") throw new Error("Expected source provider URL");
    expect(actual.content).toEqual({ type: expected.type, link: expected.link });
    expect(actual.intrinsicSize).toEqual(expected.intrinsicSize);
    expect(actual.sandbox.allowSameOrigin).toBe(expected.sandbox.allowSameOrigin ?? false);
    expect(element).toEqual(before);
  }
});

test("themed source documents retain opaque or same-origin sandbox and exact upstream iframe attributes", () => {
  const links = [
    "https://x.com/excalidraw/status/1234567890",
    "https://www.reddit.com/r/excalidraw/comments/abc123/example/",
    "https://gist.github.com/example/abc123",
  ];
  for (const link of links) for (const theme of ["light", "dark"] as const) {
    const source = getEmbedLink(link)!, result = resolveEmbed(embed(link), theme);
    if (source.type !== "document" || result.status !== "ready") throw new Error("Expected a resolved source document");
    expect(result.content).toEqual({ type: "document", html: source.srcdoc(theme) });
    expect(result.sandbox.allowSameOrigin).toBe(source.sandbox.allowSameOrigin ?? false);
    expect(result.attributes.sandbox.split(/\s+/).includes("allow-same-origin")).toBe(source.sandbox.allowSameOrigin ?? false);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  }
  const opaque = resolveEmbed(embed(links[2]!), "light"), sameOrigin = resolveEmbed(embed(links[0]!), "dark");
  if (opaque.status !== "ready" || sameOrigin.status !== "ready") throw new Error("Expected source documents");
  expect(opaque.sandbox.allowSameOrigin).toBe(false);
  expect(sameOrigin.sandbox.allowSameOrigin).toBe(true);
  const app = readFileSync(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url), "utf8");
  const sourceIframe = app.match(/<iframe\s+ref=\{\(ref\) => this\.cacheEmbeddableRef\(el, ref\)\}[\s\S]*?\/>/)?.[0];
  expect(sourceIframe).toBeDefined();
  for (const key of ["allow", "scrolling", "referrerPolicy", "title"] as const) {
    expect(sourceIframe!.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1]).toBe(opaque.attributes[key]);
  }
  expect(sourceIframe).toContain("allowFullScreen={true}");
  expect(sourceIframe).toContain('"allow-same-origin"');
  expect(sourceIframe).toContain(opaque.attributes.sandbox);
});

test("saved generated HTML resolves unchanged in an opaque iframe while pending, failed and malformed generations stay noninteractive", () => {
  const html = '<!doctype html><html><body><button onclick="this.textContent=Number(this.textContent)+1">0</button><input></body></html>';
  const element = iframe({ status: "done", html }), before = structuredClone(element);
  const result = resolveEmbed(element, "dark");
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected saved generated HTML");
  expect(result.content).toEqual({ type: "document", html });
  expect(result.intrinsicSize).toEqual({ w: element.width, h: element.height });
  expect(result.sandbox.allowSameOrigin).toBe(false);
  expect(result.attributes.sandbox).not.toContain("allow-same-origin");
  expect(element).toEqual(before);
  expect(resolveEmbed(iframe({ status: "pending" }), "light")).toMatchObject({ status: "pending" });
  expect(resolveEmbed(iframe({ status: "error", message: "Provider unavailable", code: "ERR_PROVIDER" }), "light")).toMatchObject({ status: "unavailable", reason: "failed", message: "Provider unavailable" });
  expect(resolveEmbed(iframe({ status: "error", code: "ERR_GENERATION_INTERRUPTED" }), "light")).toMatchObject({ status: "unavailable", reason: "failed", message: "Generation was interrupted" });
  expect(resolveEmbed(iframe(), "light")).toMatchObject({ status: "unavailable", reason: "missing-generation" });
  expect(resolveEmbed(iframe({ status: "done", html: 42 }), "light")).toMatchObject({ status: "unavailable", reason: "invalid-generation" });
  expect(resolveEmbed(iframe({ status: "done", html: " \n " }), "light")).toMatchObject({ status: "unavailable", reason: "empty-html" });
});

test("invalid or unapproved links, deleted elements and ordinary shapes expose no executable content", () => {
  const elements = [
    ...["not a URL", "javascript:alert(1)", "data:text/html,<script>1</script>", "https://youtube.com.attacker.invalid/embed/abc", "https://unlisted.example/page"].map(embed),
    embed(""), embed("  "),
    { ...embed("https://youtu.be/dQw4w9WgXcQ"), isDeleted: true },
    { ...iframe({ status: "done", html: "<p>Saved</p>" }), isDeleted: true },
    newElement({ type: "rectangle", x: 0, y: 0, width: 100, height: 100 }),
  ];
  const before = structuredClone(elements);
  for (const element of elements) {
    const result = resolveEmbed(element, "light");
    expect(result.status).toBe("unavailable");
    expect(result).not.toHaveProperty("content");
    expect(result).not.toHaveProperty("attributes");
  }
  expect(elements).toEqual(before);
});
