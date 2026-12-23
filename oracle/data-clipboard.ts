import { rng, writeFixture } from "./fixture";
import { randomPage, withChromiumPages } from "./data-html";
import { cut, elementMaker, TYPES, type AnyElement } from "./shape-scene";
import { words } from "./text-scene";

const { parseClipboard, serializeAsClipboardJSON } = await import("@excalidraw/excalidraw/clipboard");
const { getFileHandleType, getMimeType, normalizeFile } = await import("@excalidraw/excalidraw/data/blob");
const { reseed } = await import("@excalidraw/common");

const r = rng(Number(process.env.SEED ?? 424242));
const many = <X>(count: number, one: (i: number) => X) => Array.from({ length: count }, (_, i) => one(i));
type Item = [kind: "text" | "file", mime: string, value: string];
/** What `parseDataTransferEvent` gives for these items. */
const listOf = (items: Item[]) =>
  Object.assign(items.map(([kind, type, value]) => (kind === "text" ? { kind: "string", type, value } : { kind, type, file: new File([value], "f") })), {
    findByType(this: AnyElement[], type: string) { return this.find((item) => item.type === type) ?? null; },
    getData(this: AnyElement[], type: string) { return this.find((item) => item.type === type)?.value ?? null; },
  }) as unknown as Parameters<typeof parseClipboard>[0];

const sheet = "<html xmlns:o=\"urn:schemas-microsoft-com:office:office\"><head><meta name=Generator content=\"Microsoft Excel 15\"><style><!--table {mso-x:1}--></style></head><body link=blue>\r\n<table border=0>\r\n<!--StartFragment-->\r\n <col width=64><tr height=20>\r\n  <td height=20>Name</td>\r\n  <td align=right>1,200</td>\r\n </tr>\r\n<!--EndFragment-->\r\n</table></body></html>";
const fixed = [
  "", "plain", "<p>one</p><p>two</p>", "<img src=\"https://a.example/x.png\">", "<!DOCTYPE html><p>x<table><tr><td>y</table>z", sheet,
  "a<table>b<tr>c<td>d</td>e</tr>f</table>g", "a<table><tr><td>1<img src=http://a/></table>b", "a</foo>b", "a</p>b", "<b><p>x</b>y</p>z", "<a href=x>1<a href=y>2</a>3",
  "x<svg><title><b>y</b></title><image href=z /><text>w</text></svg>v", "<style>p {}</style>late<style>q {}</style>", "<title>t</title>u", "a</body><!-- c -->b", "a<!-- c -->b",
  "<template>hidden<img src=http://a/></template>shown", "<textarea>\n<b>&amp;</b></textarea>", "<li>a<li>b</li>c</li>d", "a<select><option>b<option>c</select>d",
  "<frameset><frame></frameset>text", "a&nbsp;", "&nbsp;<img src=http://a/>&nbsp;", "<plaintext><b>x", "a<", "a</", "a<b", "a<b c='d",
];
const pages = [...new Set([...fixed, ...many(Number(process.env.PAGES ?? 900), (i) => randomPage(r, [0, 0.1, 0.35][i % 3]!))])];

const make = elementMaker(r);
const scene = (count: number) => {
  const elements = many(count, (i) => ({ ...make(r.pick(TYPES)), index: `a${i}` }) as AnyElement);
  for (const e of elements) if (r.next() < 0.3) e.frameId = r.pick([...elements.map((o) => o.id), "elsewhere"]);
  return JSON.parse(JSON.stringify(elements)) as AnyElement[];
};
const file = (id: string) => ({ mimeType: "image/png", id, dataURL: "data:image/png;base64,iVBORw0KGgo=", created: 1700000000000 + r.int(0, 9), ...(r.next() < 0.5 ? { lastRetrieved: 1700000000001 } : {}) });
const withFiles = (elements: AnyElement[]) => {
  for (const e of elements) if (e.type === "image") e.fileId = r.pick(["f1", "f2", "7", "", null, "gone"]);
  return Object.fromEntries(["f1", "f2", "7", "unused"].filter(() => r.next() < 0.8).map((id) => [id, file(id)]));
};

const copies = many(120, () => {
  const elements = scene(r.int(1, 7));
  const files = withFiles(elements);
  const selected = elements.map((_, i) => i).filter(() => r.next() < 0.7);
  const given = r.next() < 0.8 ? files : null;
  reseed(1);
  return { elements: structuredClone(elements), selected, files: given, json: serializeAsClipboardJSON({ elements: selected.map((i) => elements[i]), files: given as any }) };
});

const skeletons = () => many(r.int(1, 3), (i) => r.pick<AnyElement>([
  { type: "rectangle", x: i, y: 2, label: { text: words(r, 2) } }, { type: "arrow", x: 1, y: i, start: { type: "ellipse" } }, { type: "text", x: 0, y: 0, text: words(r, 3) }]));
const payload = (): string => {
  const elements = scene(r.int(0, 4));
  const kind = r.next();
  const type = kind < 0.4 ? "excalidraw/clipboard" : kind < 0.6 ? "excalidraw" : kind < 0.8 ? "excalidraw-api/clipboard" : r.pick(["excalidrawlib", "", null, 5, undefined]);
  const list = type === "excalidraw-api/clipboard" ? skeletons() : elements;
  const data: AnyElement = { type, elements: r.next() < 0.1 ? r.pick([null, {}, undefined, "x"]) : list, ...(r.next() < 0.7 ? { files: withFiles(elements) } : {}), extra: [1, { a: null }] };
  const text = JSON.stringify(data, null, r.pick([0, 2]));
  return r.pick(["", "", " ", "\n", "\u00a0"]) + (r.next() < 0.08 ? text.slice(0, -r.int(1, 9)) : text) + r.pick(["", "", "\n"]);
};
const texts = ["", "  hello \n", "null", "5", "[1]", "{}", '{"type":"excalidraw"}', "a\tb\n1\t2", "graph TD\nA-->B"];
const pastes = many(420, () => {
  const items: Item[] = [];
  if (r.next() < 0.85) items.push(["text", "text/plain", r.next() < 0.6 ? payload() : r.next() < 0.5 ? r.pick(texts) : words(r, 4)]);
  if (r.next() < 0.35) items.push(["text", "text/html", r.pick(pages)]);
  if (r.next() < 0.1) items.unshift(["file", r.pick(["text/plain", "image/png"]), "bytes"]);
  if (r.next() < 0.1) items.push(["text", "text/plain", "second"]);
  return { items, plain: r.next() < 0.3 };
});

const results = await withChromiumPages(pages, async () => {
  const out: { html: unknown[]; pastes: unknown[] } = { html: [], pastes: [] };
  const brief = (data: Awaited<ReturnType<typeof parseClipboard>>) => (data.mixedContent ? { mixed: data.mixedContent.map((part) => [part.type, part.value]) } : { ...data, programmaticAPI: data.programmaticAPI || undefined });
  for (const page of pages) out.html.push([page, brief(await parseClipboard(listOf([["text", "text/html", page]])))]);
  for (const { items, plain } of pastes) out.pastes.push({ items, plain, out: brief(await parseClipboard(listOf(items), plain)) });
  return out;
});

const bytes = [
  [137, 80, 78, 71, 13, 10, 26, 10, 0], [137, 80, 78, 71], [255, 216, 255, 224], [255, 216], [71, 73, 70, 56, 57, 97, 1], [71, 73, 70, 56, 55, 97, 1],
  [82, 73, 70, 70, 1, 2, 3, 4, 87, 69, 66, 80, 86, 80, 56, 76], [82, 73, 70, 70, 1, 2, 3, 4, 87, 69, 66, 80, 86, 80], [60, 115, 118, 103], [],
];
const names = ["a.png", "a.jpg", "a.jpeg", "a.svg", "a.excalidraw", "a.excalidrawlib", "a.json", "a.excalidraw.png", "a.PNG", "png", "", ".svg", "a.txt"];
const kinds = [];
for (const name of ["a.png", "a.excalidraw", "a.excalidrawlib", "a"]) for (const type of ["", "image/png", "image/jpeg", "text/plain"]) for (const list of bytes)
  kinds.push([name, type, list, (await normalizeFile(new File([new Uint8Array(list)], name, { type }))).type.split(";")[0]]);
writeFixture("data", "clipboard", {
  html: results.html, pastes: results.pastes, copies,
  names: names.map((name) => [name, getMimeType(name), getFileHandleType({ name } as FileSystemFileHandle)]), kinds,
});
const count = (test: (out: any) => boolean) => results.pastes.filter((p: any) => test(p.out)).length;
console.log(pages.length, "pages", results.html.filter((p: any) => p[1].mixed).length, "with pictures;", pastes.length, "pastes", count((o) => o.elements), "elements",
  count((o) => o.programmaticAPI), "described", count((o) => o.mixed), "mixed;", copies.length, "copies", copies.filter((c) => c.elements.some((e) => e.frameId && c.elements.some((o) => o.id === e.frameId))).length, "framed");
