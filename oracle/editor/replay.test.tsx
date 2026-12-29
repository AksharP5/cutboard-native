/** Records the suites named in `REPLAY_SUITES` into `REPLAY_OUT`. Started by `run.ts`. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { vi } from "vitest";
import { setCustomTextMetricsProvider } from "@excalidraw/element";

import { API } from "../helpers/api";
import { configure } from "../test-utils";
import { record } from "./recorder";

import type { Case } from "./recorder";

configure({ asyncUtilTimeout: 10000 });

// Upstream looks for the clipboard when it loads.
await vi.hoisted(async () => {
  const { clipboard, completeClasses, fetchPicture, FileWithHandle, LoadingImage, objectUrls } = await import("./browser");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  vi.stubGlobal("ClipboardItem", class { constructor(readonly data: Record<string, Blob>) {} });
  vi.stubGlobal("Image", LoadingImage);
  vi.stubGlobal("File", FileWithHandle);
  vi.stubGlobal("fetch", fetchPicture);
  Object.assign(URL, objectUrls);
  completeClasses();
});
vi.mock("browser-fs-access", async () => (await import("./browser")).fileSystem);
vi.mock("image-blob-reduce", async () => (await import("./browser")).reducer);

/** What upstream's helper leaves out, without a word, of an element that is asked for. */
const LEFT_OUT = ["link", "autoResize", "originalText", "name", "crop", "labelPosition", "customData"];
const { createElement } = API;
API.createElement = (part => Object.assign(createElement(part), Object.fromEntries(Object.entries(part).filter(([key, value]) => LEFT_OUT.includes(key) && value !== undefined)))) as typeof createElement;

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
