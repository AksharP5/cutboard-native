import { rng } from "./fixture";
import { inBrowser } from "./typeface-browser";

/** A page as a browser parses it, as much of it as `parseHTMLTree` looks at. */
class Parsed {
  childNodes: Parsed[] = [];
  nodeType = 1;
  textContent = "";
  src: string | null = null;
  getAttribute() { return this.src; }
}
class ParsedImage extends Parsed {}

const build = (node: unknown): Parsed => {
  const at = node as [string, string | null | unknown[]];
  const out = at[0] === "img" ? new ParsedImage() : new Parsed();
  if (at[0] === "text") Object.assign(out, { nodeType: 3, textContent: at[1] });
  if (at[0] === "comment") out.nodeType = 8;
  if (at[0] === "img") out.src = at[1] as string | null;
  if (at[0] === "in") out.childNodes = (at[1] as unknown[]).map(build);
  return out;
};

/** Runs `use` with a `DOMParser` that gives what Chromium makes of these pages. */
export async function withChromiumPages<T>(pages: string[], use: () => Promise<T>) {
  const trees = await inBrowser<string[], unknown[]>(pages, `
    const read = n => n.nodeType === 3 ? ["text", n.textContent] : n.nodeType !== 1 ? ["comment"] :
      n instanceof HTMLImageElement ? ["img", n.getAttribute("src")] : ["in", [...n.childNodes].map(read)];
    return input.map(html => read(new DOMParser().parseFromString(html, "text/html").body));`, [], []);
  const known = new Map(pages.map((html, i) => [html, trees[i]]));
  const before = { DOMParser: globalThis.DOMParser, HTMLImageElement: globalThis.HTMLImageElement };
  Object.assign(globalThis, {
    HTMLImageElement: ParsedImage,
    DOMParser: class {
      parseFromString(html: string) {
        if (!known.has(html)) throw new Error("this page wasn't parsed");
        return { body: build(known.get(html)) };
      }
    },
  });
  return use().finally(() => Object.assign(globalThis, before));
}

const INLINE = ["b", "i", "a", "em", "strong", "span", "code", "u", "font", "nobr", "sub", "label", "small"];
const BLOCK = ["p", "p", "div", "ul", "ol", "li", "li", "dl", "dd", "dt", "h1", "h2", "blockquote", "pre", "section", "center", "form", "address", "article"];
const TABLE = ["table", "table", "tbody", "thead", "tr", "tr", "td", "td", "th", "caption", "colgroup"];
const RARE = ["button", "select", "option", "optgroup", "svg", "math", "mi", "title", "desc", "foreignObject", "object", "ruby", "rt", "rb", "noscript", "textarea", "style",
  "iframe", "template", "body", "html", "head", "marquee", "xmp", "annotation-xml", "g", "tfoot", "fieldset", "summary"];
const VOID = ["br", "br", "hr", "img", "img", "img", "input", "col", "wbr", "meta", "link", "image"];
const TEXT = ["one", "two", " ", "\n", " three ", "a b", "&amp;", "&nbsp;", "&lt;b&gt;", "&#8212;", "&#x1F600;", "&#150;", "&copy", "&notit;", "&eacute;t&eacute;", "&", "&bogus;", "<", "< x",
  "\u00e9", "\u65e5\u672c", "1", "&#0;", "&NotEqualTilde;", "x&ampy", "\r\n", "&#xD800;", "\u{1F469}\u200d\u{1F4BB}"];
const URLS = ["http://a.example/1.png", "https://b.example/x?a=1&b=2", "https://c.example/?a&amp;copy=1&copy=2&copy", "data:image/png;base64,AAAA", "/relative.png", "", "HTTP://upper.example/", " http://space.example/"];

/** Pages from tidy to hopeless: `mess` is how often a tag is out of place. */
export function randomPage(r: ReturnType<typeof rng>, mess: number) {
  const out: string[] = [];
  const open: string[] = [];
  const attributes = (tag: string) => {
    let text = "";
    if (tag === "img" || tag === "image") text += r.pick([" src=", " src = ", " SRC="]) + r.pick(['"', "'"]) + r.pick(URLS);
    if (text) text += text.includes('"') ? '"' : "'";
    if (r.next() < 0.2) text += r.pick([' class="x > y"', " style='color: red'", " hidden", ' title="&quot;hi&quot;"', " a=1 a=2", " =x", ' color="red"']);
    if (tag === "input" && r.next() < 0.5) text += " type=hidden";
    if (tag === "annotation-xml") text += r.pick(["", ' encoding="text/html"', ' encoding="MathML"']);
    return text + (r.next() < 0.1 ? r.pick(["/", " /"]) : "");
  };
  const page = r.next();
  if (page < 0.3) out.push(r.pick(["<!DOCTYPE html>", "<!doctype html>\n<html>\n<head><meta charset=utf-8><title>T</title><style>p > b {}</style></head>\n<body>\n<!--StartFragment-->", "<meta charset='utf-8'>", "<html><body>\n"]));
  for (let steps = r.pick([2, 5, 10, 20, 35]); steps > 0; steps--) {
    const x = r.next();
    if (x < 0.36) out.push(r.pick(TEXT));
    else if (x < 0.46) {
      const tag = r.pick(VOID);
      out.push(`<${tag}${attributes(tag)}>`);
    } else if (x < 0.49) out.push(r.pick(["<!-- note -->", "<!-->", "<!--a--!>", "<!x>", "<?php ?>", "</ >", "</>", "<![CDATA[c]]>", "<!DOCTYPE html>"]));
    else if (x < 0.78) {
      const tag = r.next() < mess ? r.pick(r.pick([INLINE, BLOCK, TABLE, RARE])) :
        ({ table: "tr", tbody: "tr", thead: "tr", tr: "td", ul: "li", ol: "li", select: "option", dl: "dt", ruby: "rt" } as Record<string, string>)[open.at(-1)!] ?? r.pick(r.pick([INLINE, INLINE, BLOCK, ["table", "ul", "ol"]]));
      out.push(`<${r.next() < 0.05 ? tag.toUpperCase() : tag}${attributes(tag)}>`);
      open.push(tag);
    } else if (r.next() < mess) out.push(`</${r.pick(r.pick([INLINE, BLOCK, TABLE, RARE, ["br", "body", "html", "img"]]))}>`);
    else if (open.length) out.push(`</${open.pop()}>`);
  }
  if (r.next() < 0.6) while (open.length) out.push(`</${open.pop()}>`);
  if (page > 0.1 && page < 0.3) out.push(r.pick(["<!--EndFragment-->\n</body>\n</html>", "</body></html>\n", ""]));
  return out.join("");
}
