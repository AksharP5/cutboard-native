import { rng, writeFixture } from "./fixture";
import type { AnyElement } from "./shape-scene";
import { withBrowserText } from "./text-metrics";
import { brief, words } from "./text-scene";

const { renderSpreadsheet, tryParseNumber, tryParseSpreadsheet } = await import("../upstream/excalidraw/packages/excalidraw/charts/index");
const { reseed } = await import("@excalidraw/common");
const r = rng(90210);
const many = <X>(count: number, one: (i: number) => X) => Array.from({ length: count }, (_, i) => one(i));

const numbers = [
  "", "-", "+", "1", "-1", "+-1", "-+1", "$1", "-$1", "$-1", "-$-1", "\u20ac1,234.50", "\u00a3.5", "\u00a55.", "\u20a91,2,3", "12%", "%", "-12.5%",
  "1 000", "1e5", ".", ",", "1.2.3", "..1", "1$", "abc", "\u0663", "\uff11", "\u20a9", "+$+7%", "0x10", "Infinity", " 1",
];
const amount = () => {
  const x = r.pick([r.int(0, 9), r.int(-50, 500), r.range(0, 5000), r.range(0, 1), r.int(0, 3_000_000)]);
  const text = r.next() < 0.5 ? x.toLocaleString("en-US") : String(Number(x.toFixed(2)));
  return r.next() < 0.1 ? "$" + text : r.next() < 0.1 ? text + "%" : text;
};
const NAMES = ["Q1", "2024", "Jan", "a; b", 'say "hi"', "A very long label indeed", "Supercalifragilistic"];
const name = () => (r.next() < 0.03 ? "" : r.next() < 0.6 ? words(r, r.pick([1, 1, 2, 4])) : r.pick(NAMES)).replace(/\s+/g, " ");
const quote = (cell: string, delimiter: string) =>
  r.next() < 0.1 || (cell.includes(delimiter) && r.next() < 0.9) ? r.pick(["", "", " "]) + '"' + cell.replace(/"/g, '""') + '"' + r.pick(["", "", "  "]) : cell;

/** Tables of every shape, with what goes wrong in them now and then. */
const table = () => {
  const columns = r.pick([1, 1, 2, 2, 2, 3, 4, 5, 8]);
  const rows = r.pick([1, 2, 3, 4, 5, 6, 9, 12]);
  const cells = many(rows, () => many(columns, (k) => (k === 0 && columns > 1 ? name() : amount())));
  if (r.next() < 0.6) cells.unshift(many(columns, () => name()));
  if (r.next() < 0.08) r.pick(cells)[columns - 1] = r.pick(["n/a", "", "-", "1.2.3", "."]);
  if (r.next() < 0.04) r.pick(cells).push("5");
  const delimiter = r.pick(["\t", "\t", ",", ",", ";"]);
  const end = r.pick(["\n", "\n", "\r\n", "\r"]);
  const text = cells.map((row) => row.map((cell) => quote(cell, delimiter)).join(delimiter)).join(end);
  return r.next() < 0.3 ? r.pick(["", end, "  "]) + text + end + r.pick(["", end, "  ", delimiter + delimiter]) : text;
};
const texts = [
  "", "\n\n", "hello", "hello\nworld", "a,b", "a,b\n1,2", "a\tb\n1\t2\n3\t4", '"a, b";1,200\n"c, d";3,400', '"8,456"\n"1,000"', 'x,"multi\nline",3\ny,4,5',
  '"unclosed,1\nb,2\nc,3', '""\t1\n"" ""\t2\nz\t3', '"a""",1\n"b"c,2\nd,3', "1,2,3\n4,5,6", "time\tvalue\n\n10:00\t1\n11:00\t2",
  "\u00a0a\u00a0\t1\nb\t\ufeff2", "a\t1\t2\t3\t4\nb\t5\t6\t7\t8", "\tx\ty\tz\na\t1\t2\t3", "h1\th2\th3\na\t1\t2",
  ...many(420, table),
];
const parsed = texts.map((text) => ({ text, out: tryParseSpreadsheet(text) }));
const good = parsed.flatMap((p) => (p.out.ok ? [p.out.data] : []));

const charts = await withBrowserText(() => {
  const own = rng(31337);
  return good.slice(0, 150).map((data, i) => {
    const type = (["bar", "line", "radar"] as const)[i % 3]!;
    const seed = own.pick([own.int(0, 2 ** 31), own.next(), i, -3.5]);
    const at = [own.int(-300, 300), own.int(-300, 300)] as const;
    reseed(1);
    const elements = renderSpreadsheet(type, data, ...at, seed);
    // Ids and seeds are made up in another order: upstream draws the labels of an axis twice.
    return { type, data, seed, at, elements: elements?.map((e) => ({ ...brief(e as AnyElement), id: undefined, seed: undefined })) ?? null };
  });
});
const locale = [
  0, 1, 999, 1000, 1234.5678, 1.0005, 1.0015, 2.0005, 1.2345, 0.0004, 0.0005, 0.9995, 999.9995, 999999.9996, 1e6, 123456789.125, 1e21, 1.5e21, 123456789012345678,
  1.7976931348623157e308, 5e-324, 1e-7, 0.1 + 0.2, NaN, Infinity, -1234.5, -0.0001, ...many(200, () => r.range(0, 10 ** r.int(0, 9))),
];
writeFixture("data", "charts", {
  numbers: numbers.map((text) => [text, tryParseNumber(text)].map((x) => (typeof x === "number" ? String(x) : x))),
  parsed: parsed.map(({ text, out }) => ({ text, out: JSON.parse(JSON.stringify(out, (_, x) => (typeof x === "number" && !Number.isFinite(x) ? String(x) : x))) })),
  charts: JSON.parse(JSON.stringify(charts, (_, x) => (typeof x === "number" && !Number.isFinite(x) ? String(x) : x))),
  locale: locale.map((x) => [String(x), x.toLocaleString("en-US")]),
});
const reasons = new Set(parsed.map((p) => (p.out.ok ? "" : p.out.reason)));
console.log(parsed.length, "texts", good.length, "tables", charts.length, "charts", charts.filter((c) => !c.elements).length, "refused", [...reasons]);
