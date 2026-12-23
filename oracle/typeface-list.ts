import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rng, writeFixture } from "./fixture";

// The functions wanted are private to upstream's module, so its first half is run with them exported.
const source = readFileSync(resolve(import.meta.dir, "../upstream/excalidraw/packages/element/src/listMarker.ts"), "utf8");
const start = source.indexOf("/**\n * A list marker a text starts with");
const end = source.indexOf("/** a list marker advanced by duplication");
if (start < 0 || end < 0) throw new Error("listMarker.ts has changed");
const scratch = mkdtempSync(join(tmpdir(), "typeface-list-"));
const file = join(scratch, "list.ts");
writeFileSync(file, source.slice(start, end) + "\nexport { getListItemMarker, renumberListMarker };\n");
const { getListItemMarker, renumberListMarker } = await import(file);
rmSync(scratch, { recursive: true });

const random = rng(77);
const values = ["1", "2", "9", "42", "43", "01", "007", "2024", "123456789", "1234567890", "a", "b", "h", "i", "j", "z", "A", "H", "I", "iv", "IV", "Iv", "xlii", "XCIX", "c", "xcix", "ci", "vi", "foo", "e", "1a", "é", "ııı", ""];
const texts = values.flatMap(value => ["", " ", "\n", "\t", "\u00a0"].flatMap(indent =>
  [`${value}.`, `${value})`, `(${value})`, `[${value}]`, value, `(${value}`, `${value}]`].flatMap(marker =>
    ["", " ", " foo", "foo", "\nbar", "  日本", "5"].map(rest => indent + marker + rest))));
const chosen = [
  ...texts.filter(() => random.next() < 0.12),
  "1. a\n2. b", "1. a\nb", "1. a\n(2) b", "a. x\nb. y", "a. x\nB. y", "(1) x\n(2) y", "1. a\n\n 3. b", "i. a\nii. b", "h. a\ni. b", "1\n2", "\n1. x\n2. y", "1.\n1) a",
];
writeFixture("typeface", "list_markers", chosen.map(text => {
  const marker = getListItemMarker(text);
  const byte = (offset: number) => Buffer.byteLength(text.slice(0, offset));
  return {
    text,
    marker: marker && [byte(marker.index), marker.value.length, marker.kind, marker.isUpperCase, marker.style, marker.ordinal, byte(marker.contentIndex)],
    next: marker && [1, 2, 10].map(step => renumberListMarker(text, marker, marker.ordinal + step)),
  };
}));
