/** Bundles one of the pages next to this file with upstream's sources and runs it in headless Chromium. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { inBrowser, upstreamFaces } from "./typeface-browser";

const systemFonts = [resolve(import.meta.dir, "../upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular-2048.ttf")];
/** Upstream leaves Helvetica to the system. Here as in the app that is Liberation Sans. */
const faces = [...upstreamFaces, ...upstreamFaces.filter((face) => face.family === "Liberation Sans").map((face) => ({ ...face, family: "Helvetica" }))];

/** The page puts a function called `run` on `globalThis`, which gets `input`. */
export async function runPage<I, O>(page: string, input: I): Promise<O> {
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, page)], target: "browser", format: "iife", tsconfig: resolve(import.meta.dir, "tsconfig.json"),
    define: { "import.meta.env": "{}", "import.meta.url": "location.href", "import.meta": "{}", "process.env.NODE_ENV": '"production"' },
  });
  const directory = mkdtempSync(`${tmpdir()}/render-page-`);
  try {
    writeFileSync(`${directory}/page.js`, await built.outputs[0]!.text());
    return await inBrowser<I, O>(input, `
      const errors = [];
      addEventListener("error", (event) => errors.push(event.message + " " + event.error?.stack));
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "file://${directory}/page.js"; script.onload = resolve; script.onerror = reject;
        document.head.append(script);
      });
      if (errors.length) throw new Error(errors.join("\\n"));
      return await globalThis.run(input);`, faces, systemFonts);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
