// Writes app/widget/icon_data.blood: every icon in upstream's components/icons.tsx as absolute path data.
// Run: bun --tsconfig-override=oracle/tsconfig.json scripts/widget-icons.ts
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DOMParser } from "linkedom";
import { absolutize, normalize, parsePath } from "path-data-parser";
import * as icons from "@excalidraw/excalidraw/components/icons";

const root = resolve(import.meta.dir, "..");
type Matrix = [number, number, number, number, number, number];
type Inherited = Record<string, { value: string; fromRoot: boolean }>;
const inherited = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "fill-rule", "color"];

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

function transformOf(text: string | null): Matrix {
  let result: Matrix = [1, 0, 0, 1, 0, 0];
  for (const [, name, list] of (text ?? "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const n = list!.trim().split(/[\s,]+/).map(parseFloat);
    if (name === "translate") result = multiply(result, [1, 0, 0, 1, n[0]!, n[1] ?? 0]);
    else if (name === "scale") result = multiply(result, [n[0]!, 0, 0, n[1] ?? n[0]!, 0, 0]);
    else if (name === "matrix") result = multiply(result, n as Matrix);
    else if (name === "rotate") {
      const a = n[0]! * Math.PI / 180, x = n[1] ?? 0, y = n[2] ?? 0;
      result = multiply(multiply(result, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), x, y]), [1, 0, 0, 1, -x, -y]);
    } else throw new Error(`transform ${name}`);
  }
  return result;
}

function pathOf(el: Element): string | null {
  const n = (name: string) => parseFloat(el.getAttribute(name) ?? "0") || 0;
  switch (el.localName) {
    case "path": return el.getAttribute("d");
    case "line": return `M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`;
    case "polyline": return `M${el.getAttribute("points")}`;
    case "polygon": return `M${el.getAttribute("points")}Z`;
    case "circle": case "ellipse": {
      const rx = n("r") || n("rx"), ry = n("r") || n("ry"), cx = n("cx"), cy = n("cy");
      return `M${cx + rx} ${cy}A${rx} ${ry} 0 0 1 ${cx - rx} ${cy}A${rx} ${ry} 0 0 1 ${cx + rx} ${cy}Z`;
    }
    case "rect": {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height");
      const rx = Math.min(n("rx") || n("ry"), w / 2), ry = Math.min(n("ry") || n("rx"), h / 2);
      if (!rx) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      const arc = (ex: number, ey: number) => `A${rx} ${ry} 0 0 1 ${ex} ${ey}`;
      return `M${x + rx} ${y}H${x + w - rx}${arc(x + w, y + ry)}V${y + h - ry}${arc(x + w - rx, y + h)}H${x + rx}${arc(x, y + h - ry)}V${y + ry}${arc(x + rx, y)}Z`;
    }
    default: return null;
  }
}

const number = (x: number) => String(+x.toFixed(3)).replace(/^(-?)0\./, "$1.");

/** Arc flags may be written without anything between them, which the parser can't read. */
const spaceArcs = (d: string) => d.replace(/([aA])([^a-zA-Z]*)/g, (_, command: string, list: string) => {
  const n = String.raw`\s*,?\s*([-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?)`, flag = String.raw`\s*,?\s*([01])`;
  return [...list.matchAll(new RegExp(n + n + n + flag + flag + n + n, "g"))].map(arc => command + arc.slice(1).join(" ")).join("");
});

function flatten(d: string, m: Matrix) {
  let out = "";
  for (const { key, data } of normalize(absolutize(parsePath(spaceArcs(d))))) {
    const points: number[] = [];
    for (let i = 0; i < data.length; i += 2) {
      points.push(m[0] * data[i]! + m[2] * data[i + 1]! + m[4], m[1] * data[i]! + m[3] * data[i + 1]! + m[5]);
    }
    out += key.toUpperCase() + points.map(number).join(" ");
  }
  return out;
}

/** One entry per painted shape, as the generated file explains them. */
function paintsOf(svg: Element, width: number, height: number) {
  const paints: string[] = [];
  const checkCover = (id: string) => {
    const el = svg.querySelector(`[id="${id}"]`);
    const shape = el?.firstElementChild;
    const n = (name: string) => parseFloat(shape?.getAttribute(name) ?? "0");
    if (shape?.localName === "rect" && n("width") >= width && n("height") >= height) return;
    if (shape?.localName === "path" && /^M0 0h(\d+)v(\d+)H0z$/i.test(shape.getAttribute("d") ?? "")) return;
    throw new Error(`clip ${id} cuts: ${el?.outerHTML}`);
  };
  const visit = (el: Element, m: Matrix, up: Inherited, opacity: number, unmasked = false) => {
    if (["mask", "clippath", "defs", "title"].includes(el.localName.toLowerCase())) return;
    const own: Inherited = { ...up };
    const style = Object.fromEntries((el.getAttribute("style") ?? "").split(";").filter(Boolean).map(s => s.split(":").map(x => x.trim()) as [string, string]));
    for (const name of inherited) {
      const value = style[name] ?? el.getAttribute(name);
      if (value != null) own[name] = { value, fromRoot: el === svg };
    }
    const clip = el.getAttribute("clip-path")?.match(/#([^)"']+)/)?.[1];
    if (clip) checkCover(clip);
    const mask = !unmasked && el.getAttribute("mask")?.match(/#([^)"']+)/)?.[1];
    if (mask) {
      // A filled mask clips what it masks. One made of strokes is the drawing, clipped by the shape it masks.
      const [shape] = svg.querySelector(`[id="${mask}"]`)!.children, [drawn] = el.children;
      const isFilled = (shape!.getAttribute("fill") ?? "none") !== "none";
      paints.push(`k ${flatten(pathOf((isFilled ? shape : drawn) as Element)!, m)}`);
      if (isFilled) visit(el, m, up, opacity, true);
      else visit(shape as Element, m, up, opacity);
      paints.push("x");
      return;
    }
    const css = style.transform ? transformOf(style.transform.replace(/rotate\(([-\d.]+)deg\)/, `rotate($1 ${width / 2} ${height / 2})`)) : ([1, 0, 0, 1, 0, 0] as Matrix);
    const here = multiply(multiply(m, css), transformOf(el.getAttribute("transform")));
    const alpha = opacity * parseFloat(style.opacity ?? el.getAttribute("opacity") ?? "1");
    const d = pathOf(el);
    if (d) {
      const path = flatten(d, here);
      const scale = Math.sqrt(Math.abs(here[0] * here[3] - here[1] * here[2]));
      const color = (value: string) => {
        if (value === "currentColor" || value.startsWith("var(--icon-fill-color")) return "c";
        if (value === "#fff" || value === "#1e1e1e") return "h";
        const hex = value === "white" ? "#ffffff" : value === "black" ? "#000000" : value;
        if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`color ${value}`);
        return hex.toLowerCase();
      };
      const fill = own.fill ?? { value: "black", fromRoot: true };
      const rule = own["fill-rule"]?.value === "evenodd" ? "e" : "n";
      const covers = /^M0 0(L24 0L24 24L0 24|L24 0 24 24 0 24)Z$/.test(path);
      if (!covers) {
        const painted = fill.value !== "none" ? color(fill.value) : fill.fromRoot ? "o" : "-";
        const stroke = own.stroke?.value ?? "none";
        if (stroke !== "none" && own["stroke-dasharray"]) throw new Error("dashes");
        const cap = { round: "r", square: "s", butt: "b" }[own["stroke-linecap"]?.value ?? "butt"]!;
        const join = { round: "r", bevel: "b", miter: "m" }[own["stroke-linejoin"]?.value ?? "miter"]!;
        const line = stroke === "none" ? "- 0" : `${color(stroke)}${cap}${join} ${number(parseFloat(own["stroke-width"]?.value ?? "1") * scale)}`;
        if (painted !== "-" || stroke !== "none") paints.push(`${painted} ${rule} ${line} ${number(alpha)} ${path}`);
      }
    }
    if (el.localName !== "path") for (const child of el.children) visit(child as Element, here, own, alpha);
  };
  visit(svg, [1, 0, 0, 1, 0, 0], {}, 1);
  return paints;
}

const skipped: string[] = [];
const rows: { name: string; data: string }[] = [];
function add(name: string, element: Parameters<typeof renderToStaticMarkup>[0]) {
  const markup = renderToStaticMarkup(element);
  if (!markup.startsWith("<svg")) return void skipped.push(name);
  const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement as unknown as Element;
  const [x, y, w, h] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  if (x || y) throw new Error(`${name}: viewBox origin`);
  const mirror = (svg.getAttribute("class") ?? "").includes("rtl-mirror") ? "m" : "-";
  const plain = name[0]!.toUpperCase() + name.slice(1).replace(/Icon$/, "").replace(/SVG$/, "");
  const title = rows.some(row => row.name === plain) ? `${plain}2` : plain;
  rows.push({ name: title, data: [`${w} ${h} ${mirror}`, ...paintsOf(svg, w!, h!)].join("|") });
}
for (const [name, value] of Object.entries(icons).sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (isValidElement(value)) add(name, value);
  else if (typeof value === "object" && value !== null && "$$typeof" in value) {
    const component = value as never;
    if (/^Arrowhead/.test(name)) {
      add(`${name.replace(/Icon$/, "")}End`, createElement(component, { flip: false }));
      add(`${name.replace(/Icon$/, "")}Start`, createElement(component, { flip: true }));
    } else add(name, createElement(component, { theme: "light" }));
  } else skipped.push(name);
}
const names = rows.map(row => row.name);
const twice = names.filter((name, i) => names.indexOf(name) !== i);
if (twice.length) throw new Error(`named twice: ${twice}`);
const lines = [
  "/// Upstream's icons as path data. Generated by scripts/widget-icons.ts from components/icons.tsx.",
  "namespace widget", "",
  "/// Named after upstream's exports, without the `Icon` at their end. Where two then share a name, the lowercase one has a 2.",
  "@derive(Copy, Eq, Show)", "pub struct Icon { priv at: u64 }", "",
  ...names.map((name, at) => `pub const Icon.${name}: Icon = Icon { at: ${at} }`), "",
  "/// Width, height and `m` for icons mirrored in right-to-left languages, then an entry per shape: its fill (`c` the",
  "/// current color, `h` the background, `o` the current color but only in filled tools, `-` none), its fill rule, its stroke",
  "/// (color, cap and join), stroke width, opacity and path. `k` clips what follows to a path until `x`.",
  `priv const ICON_DATA: [str; ${rows.length}] = [`,
  ...rows.map(row => `    ${JSON.stringify(row.data)},`), "]", "",
];
writeFileSync(join(root, "app/widget/icon_data.blood"), lines.join("\n"));
console.log(rows.length, "icons; not icons:", skipped.join(", "));
