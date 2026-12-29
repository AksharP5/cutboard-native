/**
 * Records what the real `App` does with the scripts in `suites/`:
 * `bun --tsconfig-override=oracle/tsconfig.json oracle/editor/run.ts [suite...]`,
 * or with what upstream's own tests do to it: `run.ts --upstream move element/resize`.
 *
 * It needs a copy of upstream at the pinned commit with its dependencies installed (`pnpm install`), since the
 * submodule has none. `EXCALIDRAW_APP` says where. The scripts are copied into its tests while they run.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { FONT_FAMILY } from "@excalidraw/common";

import { browserWidths, bundledFont } from "../typeface-browser";

const root = resolve(import.meta.dir, "../..");
const app = process.env.EXCALIDRAW_APP;
if (!app) throw new Error("set EXCALIDRAW_APP to a copy of upstream with its dependencies");
const args = process.argv.slice(2);
const isUpstream = args[0] === "--upstream";
if (isUpstream) args.shift();
const tests = args.length
  ? args
  : readdirSync(join(import.meta.dir, "suites")).map(file => basename(file, ".ts")).sort();

const suites = tests.map(test => basename(test));

const out = mkdtempSync(join(tmpdir(), "replay-"));
const copy = join(app, "packages/excalidraw/tests", basename(out));
const families = new Map<string, number>(Object.entries(FONT_FAMILY));

try {
  cpSync(import.meta.dir, copy, { recursive: true });
  cpSync(join(root, "app/mermaid/fixtures/corpus"), join(copy, "corpus"), { recursive: true });
  rmSync(join(copy, "run.ts"));
  rmSync(join(copy, isUpstream ? "replay.test.tsx" : "upstream.test.tsx"));
  // Kept between runs, so that most need no second round.
  const known = join(tmpdir(), "cutboard-replay-widths-unhinted.json");
  const widths: Record<string, number> = existsSync(known) ? JSON.parse(readFileSync(known, "utf8")) : {};
  // Upstream asks for widths while it runs and Chromium answers later, so it runs again until nothing is missing.
  for (let round = 1; round < 6; round++) {
    writeFileSync(join(out, "widths.json"), JSON.stringify(widths));
    const run = (env: Record<string, string>) => Bun.spawn(["pnpm", "exec", "vitest", "run", "--testTimeout=120000", "--hookTimeout=120000", `packages/excalidraw/tests/${basename(out)}`], {
      cwd: app, stdout: "inherit", stderr: "inherit", env: { ...process.env, REPLAY_OUT: out, CI: "1", ...env },
    }).exited;
    // Two at a time, and each in its own process, as one alone runs out of memory.
    for (let i = 0; i < tests.length; i += 2) {
      const ends = await Promise.all(tests.slice(i, i + 2).map(test => run(isUpstream ? { REPLAY_UPSTREAM: test } : { REPLAY_SUITES: test })));
      // What upstream's tests assert may fail in this setting, which is of no interest here.
      if (!isUpstream && ends.some(Boolean)) throw new Error("the scripts did not play");
    }
    const missing = new Set(suites.flatMap(suite => JSON.parse(readFileSync(join(out, `${suite}.missing.json`), "utf8")) as string[]));
    if (!missing.size) break;
    console.log(`round ${round}: ${missing.size} new widths`);
    const keys = [...missing];
    const measured = await browserWidths(keys.map(key => {
      const [font, ...text] = key.split("\n");
      const [, size, name] = /^([\d.e+-]+)px "?([^,"]+)/.exec(font!)!;
      return { font: bundledFont(families.get(name!) ?? FONT_FAMILY.Helvetica, Number(size)), text: text.join("\n") };
    }));
    measured.forEach((width, i) => { widths[keys[i]!] = width; });
  }
  writeFileSync(known, JSON.stringify(widths));
  const fixtures = join(root, "app/editor/fixtures");
  mkdirSync(fixtures, { recursive: true });
  cpSync(join(app, "packages/excalidraw/locales/en.json"), join(fixtures, "words.json"));
  for (const suite of suites) cpSync(join(out, `${basename(suite)}.json`), join(fixtures, `${isUpstream ? "upstream-" : ""}${basename(suite)}.json`));
} finally {
  rmSync(copy, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
}
