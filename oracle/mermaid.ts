/**
 * Runs the real converter (`@excalidraw/mermaid-to-excalidraw`) and Pele on every definition of
 * `app/mermaid/fixtures/corpus` and records what they produce. The browser parts they reach for (canvas text widths, the
 * DOM parser, CSS color checks, HTML entities) are stood in for here; `MetricsWidths` in Blood measures the same way.
 * Lengths and angles have the last digit of the engine, so what is kept comes from Node 27, through `oracle/v8.ts mermaid`.
 * `bun --tsconfig-override=oracle/tsconfig.json oracle/mermaid.ts [type...]` runs some types; `--dump <dir>` also writes full outputs, and
 * `--fixtures <dir>` takes the `corpus` there and writes `expected` there, for definitions that are not to be kept.
 * `MERMAID_FIXTURES=<dir> blood test app/mermaid -k corpus` then plays those.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DOMParser } from "linkedom";
import { decodeHTML } from "entities";
import { MERMAID_TO_EXCALIDRAW_CONFIG, isMaybeMermaidDefinition } from "@excalidraw/excalidraw/mermaid";
import { BOLD, REGULAR } from "./mermaid/metrics";

const root = resolve(import.meta.dir, "..");
process.env.TZ = "UTC";
export const NOW = Date.UTC(2024, 0, 15, 12, 30, 0);
const realDate = Date;
globalThis.Date = class extends realDate {
  constructor(...args: any[]) {
    // @ts-ignore a clock stopped at NOW
    super(...(args.length === 0 ? [NOW] : args));
  }
  static override now() {
    return NOW;
  }
} as DateConstructor;

// linkedom escapes the attributes of XML documents when they are read, which browsers don't.
let proto = new DOMParser().parseFromString("<svg/>", "image/svg+xml").documentElement;
while (!Object.hasOwn(proto, "getAttribute")) proto = Object.getPrototypeOf(proto);
proto.getAttribute = function (this: Element, name: string) {
  return this.getAttributeNode(name)?.value ?? null;
};

const unpack = (packed: string) => Array.from({ length: 95 }, (_, i) => parseInt(packed.substr(i * 2, 2), 36));
const regular = unpack(REGULAR);
const bold = unpack(BOLD);
const zeroWidth = (c: number) =>
  c === 0xad || (c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0xdc00 && c <= 0xdfff) || (c >= 0xfe00 && c <= 0xfe0f) || c === 0xfeff;
const wide = (c: number) =>
  (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
  (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0xd800 && c <= 0xdbff);

/** Pele's own estimate, 8% wider in Excalifont and 4% wider in italics so that no style can be mixed up unnoticed. */
function measure(font: string, text: string): number {
  const m = /^(italic )?(bold )?([\d.e+-]+)px (.*)$/.exec(font);
  if (!m) throw new Error(`unexpected font ${font}`);
  const mono = m[4] === "monospace";
  const table = m[2] ? bold : regular;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32) continue;
    if (c < 127) units += mono ? 600 : table[c - 32]!;
    else if (zeroWidth(c)) continue;
    else if (wide(c)) units += mono ? 1200 : 1000;
    else units += mono ? 600 : 580;
  }
  if (m[4]!.startsWith("Excalifont")) units *= 1.08;
  if (m[1]) units *= 1.04;
  return (units * Number(m[3])) / 1000;
}

/** Colors that Chrome takes and Bun doesn't. Chrome's canvas writes them as they are, and `currentcolor` as black. */
const modernColor = /^(oklab|oklch|lab|lch|color)\([^()]+\)$/i;

/** Bun's reading of a CSS color, for Node too. */
const readColors = new Map<string, any>();
const cssColor = (text: string): { r: number; g: number; b: number; a: number } | null => {
  if (!readColors.has(text)) {
    const program = "console.log(JSON.stringify(Bun.color(process.argv.at(-1), '{rgba}')))";
    readColors.set(text, typeof Bun === "undefined" ? JSON.parse(execFileSync("bun", ["-e", program, "--", text], { encoding: "utf8" })) : Bun.color(text, "{rgba}"));
  }
  return readColors.get(text);
};

class Context {
  font = "10px sans-serif";
  #fill = "#000000";
  measureText(text: string) {
    return { width: measure(this.font, text) };
  }
  get fillStyle() {
    return this.#fill;
  }
  set fillStyle(value: string) {
    if (/^currentcolor$/i.test(value)) {
      this.#fill = "#000000";
      return;
    }
    if (modernColor.test(value)) {
      this.#fill = value;
      return;
    }
    const c = cssColor(value.toLowerCase());
    if (!c) return;
    const h = (n: number) => n.toString(16).padStart(2, "0");
    this.#fill = c.a === 1 ? `#${h(c.r)}${h(c.g)}${h(c.b)}` : `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;
  }
}
Object.assign(globalThis, {
  OffscreenCanvas: class {
    getContext() {
      return new Context();
    }
  },
  DOMParser,
  CSS: { supports: (_: string, value: string) => !/\bvar\(/i.test(value) && (/^currentcolor$/i.test(value) || modernColor.test(value) || cssColor(value.toLowerCase()) !== null) },
  document: {
    createElement(tag: string) {
      if (tag === "canvas") return { getContext: () => new Context() };
      if (tag !== "textarea") throw new Error(`no ${tag} here`);
      return {
        value: "",
        set innerHTML(html: string) {
          this.value = decodeHTML(html).replace(/\r\n?/g, "\n").replaceAll("\0", "\ufffd");
        },
      };
    },
  },
});

// The converter's random ids, counted from 1 in each run. `v8.ts` puts the same in place of the package.
let ids = 0;
Object.assign(globalThis, { countedId: () => `nanoid~${++ids}` });
if (typeof Bun !== "undefined") Bun.plugin({
  name: "counted-ids",
  setup(build) {
    build.module("nanoid", () => ({ exports: { nanoid: () => (globalThis as any).countedId() }, loader: "object" }));
  },
});

const { parseMermaidToExcalidraw } = await import("../node_modules/@excalidraw/mermaid-to-excalidraw/dist/index.js");
const { renderPeleSvg } = await import("../node_modules/@excalidraw/mermaid-to-excalidraw/dist/pele/parsePele.js");

export const fnv = (text: string): string => {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) h = ((h ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h.toString(16).padStart(16, "0");
};

/** Keys sorted, `undefined` dropped, image ids fixed: the same text the Blood side prints. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "number") return Object.is(value, -0) ? 0 : value;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]),
  );
};

/** `themeVariables.fontSize` of every fifth definition's second run. */
const SIZES = [12, 32, 16, 27.5, 48];

export async function run(text: string, fontSize?: number) {
  const config = fontSize === undefined ? MERMAID_TO_EXCALIDRAW_CONFIG : { ...MERMAID_TO_EXCALIDRAW_CONFIG, themeVariables: { fontSize: `${fontSize}px` } };
  let svg: string;
  const errors: string[] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  try {
    try {
      svg = await renderPeleSvg(text, fontSize === undefined ? config : { ...config, fontSize: parseInt(`${fontSize}`) });
    } catch (error) {
      return { error: String((error as Error).message), maybe: isMaybeMermaidDefinition(text) };
    }
    ids = 0;
    const result = await parseMermaidToExcalidraw(text, config);
    const image = result.elements[0]?.type === "image" ? result.elements[0] : undefined;
    if (image) {
      const data = result.files && Object.values(result.files)[0];
      if (!data) throw new Error("Mermaid returned an image without a file");
      const shown = Buffer.from(data.dataURL.slice("data:image/svg+xml;base64,".length), "base64").toString("utf8");
      if (shown !== svg && errors.length === 0) throw new Error("the image is not the SVG");
      svg = shown;
      image.fileId = "image";
    }
    return { svg, elements: JSON.stringify(canonical(result.elements)), maybe: isMaybeMermaidDefinition(text), errors };
  } finally {
    console.error = log;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--dump");
  const dump = at === -1 ? undefined : args.splice(at, 2)[1];
  const own = args.indexOf("--fixtures");
  const fixtures = own === -1 ? (process.env.MERMAID_FIXTURES ?? join(root, "app/mermaid/fixtures")) : resolve(args.splice(own, 2)[1]!);
  const corpus = join(fixtures, "corpus");
  mkdirSync(join(fixtures, "expected"), { recursive: true });
  for (const file of readdirSync(corpus).sort()) {
    const type = file.replace(".json", "");
    if (args.length > 0 && !args.includes(type)) continue;
    const cases: string[] = JSON.parse(readFileSync(join(corpus, file), "utf8"));
    const expected: unknown[] = [];
    let failed = 0;
    for (const [i, text] of cases.entries()) {
      const r = await run(text);
      if ("error" in r) {
        failed++;
        expected.push({ maybe: r.maybe, error: r.error });
      } else {
        if (r.errors!.length) console.log(type, i, r.errors);
        const fontSize = i % 5 === 0 ? SIZES[(i / 5) % SIZES.length] : undefined;
        const sized = fontSize && (await run(text, fontSize));
        expected.push({
          maybe: r.maybe, svg: fnv(r.svg), elements: fnv(r.elements),
          ...(sized && !("error" in sized) ? { sized: { fontSize, svg: fnv(sized.svg), elements: fnv(sized.elements) } } : {}),
        });
      }
      if (dump) {
        mkdirSync(join(dump, type), { recursive: true });
        writeFileSync(join(dump, type, `${i}.mmd`), text);
        writeFileSync(join(dump, type, `${i}.svg`), "error" in r ? r.error! : r.svg);
        if (!("error" in r)) writeFileSync(join(dump, type, `${i}.elements`), r.elements);
      }
    }
    writeFileSync(join(fixtures, "expected", file), JSON.stringify(expected) + "\n");
    console.log(type, cases.length, "failing definitions", failed);
  }
}
