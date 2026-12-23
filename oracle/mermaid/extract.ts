/**
 * Collects the Mermaid definitions the `mermaid` suite runs on, once per Pele version:
 * `bun oracle/mermaid/extract.ts <checkout of obsidianmd/pele 1.13.0>`. Every definition comes from a string literal in
 * Pele's own tests (many of them Mermaid's), Mermaid's documentation examples, or a seeded mutation of those.
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { detectType } from "pele";
import { rng } from "../fixture";

const pele = resolve(process.argv[2]!);
const out = resolve(import.meta.dir, "../../app/mermaid/fixtures/corpus");
const LIMITS = { written: 170, bytes: 90_000, mutated: 60 };

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "upstream" || name === "website" ? [] : files(path);
    return /\.(ts|js)$/.test(name) ? [path] : [];
  });

const byType = new Map<string, Set<string>>();
const add = (text: string) => {
  if (text.length > 6000 || text.length < 4) return;
  let type: string | null = null;
  try {
    type = detectType(text);
  } catch {
    type = "broken";
  }
  if (type === null) return;
  if (!byType.has(type)) byType.set(type, new Set());
  byType.get(type)!.add(text);
};

for (const name of readdirSync(join(pele, "tests/corpus"))) {
  const samples = JSON.parse(readFileSync(join(pele, "tests/corpus", name), "utf8"));
  if (Array.isArray(samples)) for (const s of samples) if (typeof s === "string") add(s);
}
const literal = /`((?:[^`\\]|\\.)*)`|'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
for (const file of files(join(pele, "tests")).sort()) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(literal)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? "";
    if (/\$\{/.test(raw)) continue;
    try {
      add(new Function("return `" + raw.replace(/(?<!\\)`/g, "\\`") + "`")() as string);
    } catch {}
  }
}

const FRAGMENTS = [
  "\n", " ", ";", ":", "-->", "---", "[", "]", "(", ")", "{", "}", '"', "'", "%%", "%% note\n", "<br>", "<b>", "#quot;", "&amp;", "|", "end\n",
  "é", "漢字", "😀", "\t", ",", "=", "#", "@", "*", "_", "0", "9999", "-1", "\\n", "style A fill:#f00\n", "accTitle: t\n",
];
const report: string[] = [];
for (const [type, set] of [...byType].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
  const random = rng(7 + type.length * 31);
  const all = [...set];
  const kept: string[] = [];
  let bytes = 0;
  const step = Math.max(1, all.length / LIMITS.written);
  for (let i = 0; i < all.length; i += step) {
    const text = all[Math.floor(i)]!;
    if (bytes + text.length > LIMITS.bytes) continue;
    kept.push(text);
    bytes += text.length;
  }
  const mutated = new Set<string>();
  for (let tries = 0; mutated.size < LIMITS.mutated && tries < 2000; tries++) {
    let s = random.pick(kept);
    if (s.length > 900) continue;
    for (let k = random.int(1, 3); k > 0; k--) {
      const pos = random.int(0, s.length);
      const r = random.next();
      if (r < 0.4) s = s.slice(0, pos) + random.pick(FRAGMENTS) + s.slice(pos);
      else if (r < 0.7) s = s.slice(0, pos) + s.slice(pos + random.int(1, 4));
      else s = s.slice(0, pos) + s.slice(pos, pos + random.int(1, 12)) + s.slice(pos);
    }
    if (s.isWellFormed() && !set.has(s)) mutated.add(s);
  }
  const cases = [...kept.filter((s) => s.isWellFormed()), ...mutated];
  writeFileSync(join(out, `${type}.json`), JSON.stringify(cases, null, 0) + "\n");
  report.push(`${type} ${all.length} -> ${cases.length}`);
}
console.log(report.join("\n"));
