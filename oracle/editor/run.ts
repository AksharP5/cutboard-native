/**
 * Records what the real `App` does with the scripts in `suites/`:
 * `bun --tsconfig-override=oracle/tsconfig.json oracle/editor/run.ts [suite...]`.
 *
 * It needs a copy of upstream at the pinned commit with its dependencies installed (`pnpm install`), since the
 * submodule has none. `EXCALIDRAW_APP` says where. The scripts are copied into its tests while they run.
 */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { FONT_FAMILY } from "@excalidraw/common";

import { browserWidths, bundledFont } from "../typeface-browser";

const root = resolve(import.meta.dir, "../..");
const app = process.env.EXCALIDRAW_APP;
if (!app) throw new Error("set EXCALIDRAW_APP to a copy of upstream with its dependencies");
const suites = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(join(import.meta.dir, "suites")).map(file => basename(file, ".ts")).sort();

const out = mkdtempSync(join(tmpdir(), "replay-"));
const copy = join(app, "packages/excalidraw/tests", basename(out));
const families = new Map<string, number>(Object.entries(FONT_FAMILY));

try {
  cpSync(import.meta.dir, copy, { recursive: true });
  rmSync(join(copy, "run.ts"));
  const widths: Record<string, number> = {};
  // Upstream asks for widths while it runs and Chromium answers later, so it runs again until nothing is missing.
  for (let round = 1; round < 6; round++) {
    writeFileSync(join(out, "widths.json"), JSON.stringify(widths));
    const { exitCode } = Bun.spawnSync(["pnpm", "exec", "vitest", "run", `packages/excalidraw/tests/${basename(out)}`], {
      cwd: app, stdout: "inherit", stderr: "inherit",
      env: { ...process.env, REPLAY_OUT: out, REPLAY_SUITES: suites.join(","), CI: "1" },
    });
    if (exitCode) process.exit(exitCode);
    const missing = new Set(suites.flatMap(suite => JSON.parse(readFileSync(join(out, `${suite}.missing.json`), "utf8")) as string[]));
    if (!missing.size) break;
    console.log(`round ${round}: ${missing.size} new widths`);
    const keys = [...missing];
    const measured = await browserWidths(keys.map(key => {
      const [font, ...text] = key.split("\n");
      const [, size, name] = /^([\d.e+-]+)px "?([^,"]+)/.exec(font!)!;
      return { font: bundledFont(families.get(name!) ?? FONT_FAMILY.Excalifont, Number(size)), text: text.join("\n") };
    }));
    measured.forEach((width, i) => { widths[keys[i]!] = width; });
  }
  const fixtures = join(root, "app/editor/fixtures");
  mkdirSync(fixtures, { recursive: true });
  cpSync(join(app, "packages/excalidraw/locales/en.json"), join(fixtures, "words.json"));
  for (const suite of suites) cpSync(join(out, `${suite}.json`), join(fixtures, `${suite}.json`));
} finally {
  rmSync(copy, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
}
