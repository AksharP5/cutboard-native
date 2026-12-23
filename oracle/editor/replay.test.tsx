/** Records the suites named in `REPLAY_SUITES` into `REPLAY_OUT`. Started by `run.ts`. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { charWidth, setCustomTextMetricsProvider } from "@excalidraw/element";
import type { FontString } from "@excalidraw/element/types";

import { record } from "./recorder";

import type { Case } from "./recorder";

const out = process.env.REPLAY_OUT!;
const widthsFile = `${out}/widths.json`;

for (const suite of process.env.REPLAY_SUITES!.split(",")) {
  it(suite, { timeout: 1_800_000 }, async () => {
    const known: Record<string, number> = existsSync(widthsFile) ? JSON.parse(readFileSync(widthsFile, "utf8")) : {};
    const missing = new Set<string>();
    setCustomTextMetricsProvider({
      getLineWidth(text, font) {
        const key = `${font}\n${text}`;
        const width = known[key];
        if (width !== undefined) return width;
        missing.add(key);
        charWidth.clearCache(font as FontString);
        return text.length * parseFloat(font) * 0.5;
      },
    });
    const { cases } = (await import(`./suites/${suite}.ts`)) as { cases: Case[] };
    const only = process.env.REPLAY_CASE;
    const recorded = [];
    for (const one of cases) if (!only || one.name.includes(only)) recorded.push(await record(one));
    writeFileSync(`${out}/${suite}.json`, `${JSON.stringify(recorded)}\n`);
    writeFileSync(`${out}/${suite}.missing.json`, JSON.stringify([...missing]));
  });
}
