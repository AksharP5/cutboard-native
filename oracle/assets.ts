/**
 * Cutboard's own search for logos and its checks of pictures, as the TypeScript version of Cutboard had them. That is
 * the last commit before "remove the Rust and Bun app that the Blood one replaces":
 *   git worktree add /tmp/old-cutboard 14d0a3c && OLD_CUTBOARD=/tmp/old-cutboard bun oracle/assets.ts
 */
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { rng, writeFixture } from "./fixture";

const old = process.env.OLD_CUTBOARD;
if (!old) throw new Error("OLD_CUTBOARD is the folder of the old version");
const { searchAssets, searchCatalog, assetSearchSchema } = await import(join(old, "engine/asset-search.ts"));
const { normalizeAsset, safeSvg } = await import(join(old, "engine/assets.ts"));
const catalog = await Bun.file(join(old, "assets/catalog/lobe-logos.json")).json();

type Candidate = { title: string; assetUrl: string; svgColor?: string; rationale: string };
const random = rng(20261225);
const words = (text: string) => text.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z\d]+/g) ?? [];

const asked: [query: string, context: string][] = [
  ["OpenAI", ""], ["openai logo", ""], ["OpenAI color", ""], ["OpenAI mono dark", ""], ["OpenAI wordmark", ""], ["Claude", ""], ["Claude Code", ""], ["ClaudeCode", ""],
  ["Claude Monet", ""], ["Claude", "the impressionist painter"], ["Gemini", ""], ["Gemini", "crypto exchange"], ["Gemini", "Google CLI agent"], ["Gemini CLI", ""],
  ["Hermes", ""], ["Hermes", "Nous Research agent"], ["Hermes", "luxury fashion house"], ["Nous Research", ""], ["Grok", ""], ["Grok", "the meaning of the verb"],
  ["Mistral", "wind and weather"], ["Mistral", "the AI company"], ["Apple", "fruit"], ["Apple", ""], ["logo", ""], ["brand mark", ""], ["", ""], ["  ", "x"], ["Google", ""],
  ["Google", "Gemini"], ["Microsoft Azure", ""], ["Azure AI", ""], ["DeepSeek text", ""], ["DeepSeek mark color", ""], ["Meta", ""], ["Meta AI", ""], ["OpenCode", "agent"],
  ["Codex", "OpenAI CLI"], ["Qwen", "Alibaba"], ["v0", ""], ["Cursor", ""], ["Cursor", "cli"], ["Hugging Face", ""], ["huggingface", ""], ["nothing like this", ""], ["Zürich", ""],
];
const nouns = ["agent", "cli", "model", "app", "company", "logo", "the", "Google", "AI", "cloud", "research", "exchange", "painter", "code", "image", "video", "provider"];
const styles = ["", "", "", " logo", " color", " mono", " dark", " wordmark", " text", " mark", " icon light"];
for (let i = 0; i < 700; i++) {
  const entry = random.pick(catalog.entries) as { id: string; fullTitle: string };
  const name = random.pick([entry.id, entry.fullTitle, entry.fullTitle.toLowerCase(), words(entry.fullTitle).join(""), random.pick(words(`${entry.id} ${entry.fullTitle}`))]);
  asked.push([name + random.pick(styles), Array.from({ length: random.int(0, 3) }, () => random.pick(nouns)).join(" ")]);
}
const found = asked.map(([query, context], i) => {
  const candidates = searchCatalog({ query, context }) as Candidate[];
  return { query, context, ...(i < 12 ? { candidates } : { brief: candidates.map(c => [c.title, c.assetUrl.split("/icons/")[1], c.svgColor ?? "", c.rationale.split(" ")[0]]) }) };
});

const index = [
  { id: 1, title: "Notion", category: "Software", route: "https://svgl.app/library/notion.svg", url: "https://www.notion.so/", wordmark: "https://svgl.app/library/notion-wordmark.svg" },
  { id: 2, title: "Linear", category: ["Software", "Design"], route: { light: "https://svgl.app/library/linear.svg", dark: "https://svgl.app/library/linear_dark.svg" }, url: "https://linear.app/", brandUrl: "https://linear.app/brand" },
  { id: 3, title: "Hermes", category: "Shopping", route: "https://svgl.app/library/hermes.svg", url: "https://www.hermes.com/luxury/fashion" },
  { id: 4, title: "Hermes Mail", category: "Software", route: "https://svgl.app/library/hermes-mail.svg", url: "https://hermes-mail.example/" },
  { id: 5, title: "Gemini", category: "Google", route: "https://svgl.app/library/gemini.svg", url: "https://gemini.google.com/app" },
  { id: 6, title: "Gemini Exchange", category: "Crypto", route: "https://svgl.app/library/gemini-exchange.svg", url: "https://www.gemini.com/cryptocurrency" },
  { id: 7, title: "Vercel", category: ["Hosting", "Vercel"], route: { light: "https://svgl.app/library/vercel.svg", dark: "https://svgl.app/library/vercel_dark.svg" }, wordmark: { light: "https://svgl.app/library/vercel_wordmark.svg", dark: "https://svgl.app/library/vercel_wordmark_dark.svg" }, url: "https://vercel.com" },
  { id: 8, title: "Notion Calendar", category: "Software", route: "https://svgl.app/library/notion-calendar.svg", url: "https://calendar.notion.so/" },
  { id: 9, title: "Apple Music", category: ["Music"], route: "https://svgl.app/library/apple-music.svg", url: "https://music.apple.com" },
  { id: 10, title: "Apple", category: "Software", route: { light: "https://svgl.app/library/apple.svg", dark: "https://svgl.app/library/apple_dark.svg" }, url: "https://www.apple.com" },
];
const picture = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><path d="M10 10h60v20H10z"/></svg>');
const searches = [
  ["Notion", ""], ["notion wordmark", ""], ["Linear", ""], ["Linear dark", ""], ["Linear logo", "design tool"], ["Hermes", "luxury fashion"], ["Hermes", "software"], ["Gemini", "crypto exchange"],
  ["Gemini", "winklevoss"], ["Vercel wordmark", ""], ["Vercel dark wordmark", ""], ["Vercel", "Google"], ["Notion", "calendar"], ["Notion Calendar", ""], ["Apple Music", ""], ["Apple", "fruit"], ["Nobody", ""],
  ["Music", ""], ["logo", ""], ["OpenAI", ""], ["Hermes", ""], ["Linear", "linear app"], ["Stripe", ""],
] as const;
const searched = [];
for (const [query, context] of searches) for (const mode of ["works", "index fails", "pictures fail"]) for (const kind of ["logo", "image"]) {
  if (kind === "image" && mode !== "works") continue;
  const urls: string[] = [];
  const { candidates, warnings } = await searchAssets(assetSearchSchema.parse({ query, context, kind }), {
    download: async (url: string) => {
      urls.push(url);
      if (url.startsWith("https://api.svgl.app")) {
        if (mode === "index fails") throw new Error("Asset source returned HTTP 503.");
        return { bytes: Buffer.from(JSON.stringify(index)), contentType: "application/json", url };
      }
      if (mode === "pictures fail") throw new Error("Asset source returned HTTP 404.");
      return { bytes: picture, contentType: "image/svg+xml", url };
    },
  });
  searched.push({ query, context, kind, mode, urls, warnings: warnings.sort(), candidates: candidates.map(({ previewDataURL, ...rest }: Candidate & { previewDataURL?: string }) => ({ ...rest, hasPreview: previewDataURL !== undefined })) });
}

const ns = 'xmlns="http://www.w3.org/2000/svg"';
const box = '<rect width="10" height="10"/>';
const svgs = [
  `<svg ${ns} width="80" height="40">${box}</svg>`, `<svg ${ns} width="80px" height="40px" viewBox="0 0 8 4">${box}</svg>`, `<svg ${ns} viewBox="0 0 24 12">${box}</svg>`,
  `<svg ${ns} viewBox="0,0,24.5,12.25">${box}</svg>`, `<svg ${ns} width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor">${box}</svg>`, `<svg ${ns} width="100%" viewBox="0 0 30 10">${box}</svg>`,
  `<svg ${ns} width="5120" height="2560">${box}</svg>`, `<svg ${ns} viewBox="0 0 10000 100">${box}</svg>`, `<svg ${ns} width="0" height="4">${box}</svg>`, `<svg ${ns}>${box}</svg>`,
  `<svg ${ns} width="20000" height="4">${box}</svg>`, `<svg ${ns} width="10000" height="10000">${box}</svg>`, `<svg ${ns} width="4" height="4" viewBox="0 0 a b">${box}</svg>`, `<svg ${ns} width=".5" height=".5">${box}</svg>`,
  `<?xml version="1.0"?><!-- made by hand --><svg ${ns} width="4" height="4">${box}</svg>`, `<!DOCTYPE svg><svg ${ns} width="4" height="4">${box}</svg>`, `<?xml-stylesheet href="a.css"?><svg ${ns} width="4" height="4">${box}</svg>`,
  `<!DOCTYPE svg [<!ENTITY a "b">]><svg ${ns} width="4" height="4">${box}</svg>`, `<html><body/></html>`,
  ...[
    "<script>alert(1)</script>", "<foreignObject><p>a</p></foreignObject>", "<iframe/>", "<object/>", "<embed/>", "<audio/>", "<video/>", '<animate attributeName="x"/>', "<animateMotion/>", "<animateTransform/>", "<set/>", "<discard/>",
    '<rect onclick="a()"/>', '<rect ONLOAD="a()"/>', '<a href="javascript:alert(1)"/>', '<a href=" JavaScript :alert(1)"/>', '<a href="vbscript:a"/>', '<rect fill="\\75rl(a)"/>', '<image href="https://example.com/a.png"/>', '<image href="data:image/png;base64,AAAA"/>',
    '<use href="#a"/>', '<use xlink:href="#a" xmlns:xlink="http://www.w3.org/1999/xlink"/>', '<use href="a.svg#a"/>', '<rect fill="url(#a)"/>', '<rect fill="url(https://example.com/#a)"/>', '<rect style="fill:url(\'#a\')"/>', '<rect style="fill:url( https://example.com/a )"/>',
    "<style>@import 'a.css';</style>", "<style>.a{fill:url(#b)}</style>", "<style>.a{fill:url(//example.com/b)}</style>", '<rect style="width:expression(a)"/>', "<style>.a{fill:\\72 ed}</style>", '<a href="https://example.com/">link</a>', "<title>Plain</title><desc>words javascript: here</desc>", '<image src="a.png"/>',
    '<rect fill="url(&#35;a)"/>', '<a href="java&#115;cript:a"/>',
  ].map(inside => `<svg ${ns} width="4" height="4">${box}${inside}</svg>`),
];
const checked = svgs.map((svg, i) => {
  const color = i % 3 === 0 ? "#111315" : undefined;
  try {
    const { document } = require("linkedom").parseHTML("<html></html>");
    const text = safeSvg(Buffer.from(svg), color).toString();
    const holder = document.createElement("div");
    holder.innerHTML = text.replace(/<\?.*?\?>|<!--.*?-->/g, "");
    const root = holder.querySelector("svg");
    return { svg, color: color ?? null, width: root.getAttribute("width"), height: root.getAttribute("height"), viewBox: root.getAttribute("viewBox") ?? root.getAttribute("viewbox"), rootColor: root.getAttribute("color") };
  } catch (error) { return { svg, color: color ?? null, error: (error as Error).message }; }
});

function painted(width: number, height: number, paint: (c: ReturnType<ReturnType<typeof createCanvas>["getContext"]>) => void, type: "png" | "jpeg" | "webp" = "png") {
  const canvas = createCanvas(width, height);
  paint(canvas.getContext("2d"));
  return Buffer.from(canvas.toBuffer(`image/${type}` as "image/png"));
}
const marks: [string, Buffer][] = [
  ["margins", painted(80, 40, c => { c.fillStyle = "#123456"; c.fillRect(10, 10, 60, 20); })],
  ["see-through margins", painted(50, 50, c => { c.fillStyle = "rgba(200, 10, 10, 0.02)"; c.fillRect(3, 4, 11, 12); c.fillStyle = "#0a0"; c.fillRect(20, 21, 5, 6); })],
  ["opaque", painted(30, 20, c => { c.fillStyle = "#fff"; c.fillRect(0, 0, 30, 20); c.fillStyle = "#000"; c.fillRect(8, 8, 4, 4); })],
  ["empty", painted(20, 20, () => {})],
  ["one pixel", painted(1, 1, c => { c.fillStyle = "#f00"; c.fillRect(0, 0, 1, 1); })],
  ["wide", painted(4000, 100, c => { c.fillStyle = "#00f"; c.fillRect(0, 0, 4000, 100); })],
  ["jpeg", painted(64, 32, c => { c.fillStyle = "#0ff"; c.fillRect(0, 0, 64, 32); }, "jpeg")],
  ["webp", painted(64, 32, c => { c.fillStyle = "#0ff"; c.fillRect(16, 8, 32, 16); }, "webp")],
  ["svg", picture], ["empty svg", Buffer.from(`<svg ${ns} width="10" height="10"/>`)], ["text", Buffer.from("not an image")], ["nothing", Buffer.alloc(0)],
];
const pictures = [];
for (const [name, bytes] of marks) for (const kind of ["logo", "image"]) {
  const base = { name, kind, bytes: bytes.toString("base64") };
  try {
    const { mimeType, width, height, hasAlpha, previewDataURL } = await normalizeAsset(bytes, kind);
    const preview = Buffer.from(previewDataURL.split(",")[1], "base64");
    pictures.push({ ...base, mimeType, width, height, hasAlpha, preview: [preview.readUInt32BE(16), preview.readUInt32BE(20)] });
  } catch (error) { pictures.push({ ...base, error: (error as Error).message }); }
}

writeFixture("assets", "assets", { found, index, searched, checked, pictures });
