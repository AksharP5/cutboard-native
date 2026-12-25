/** A canvas outside of a browser, with upstream's fonts, for scenes that need the size of a text or a small picture. */
import { readFileSync } from "node:fs";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { setCustomTextMetricsProvider } from "@excalidraw/element";
import { decompress } from "wawoff2";

import { upstreamFaces } from "./typeface-browser";

/** Each family's faces under names of their own, in the order CSS looks in them: the face declared last comes first. */
const faces = new Map<string, string[]>();
for (const [index, { family, uri, descriptors }] of upstreamFaces.entries()) {
  // Xiaolai comes in hundreds of slices, and only Excalifont falls back to it, for Chinese.
  if (family === "Xiaolai" || (family === "Assistant" && descriptors.weight !== "400")) continue;
  const name = `Face ${index}`;
  if (!GlobalFonts.register(Buffer.from(await decompress(readFileSync(uri))), name)) throw new Error(`Cannot load ${uri}`);
  faces.set(family, [`"${name}"`, ...(faces.get(family) ?? [])]);
}

const context = createCanvas(1, 1).getContext("2d");
setCustomTextMetricsProvider({
  getLineWidth(text, font) {
    const [, size, families] = font.match(/^(.*?px\s+)(.+)$/)!;
    // Every list ends in the font that stands in for the system's.
    const named = [...families!.split(",").map((family) => family.trim().replaceAll('"', "")), "Liberation Sans"];
    context.font = size + named.flatMap((family) => faces.get(family) ?? []).join(", ");
    return context.measureText(text).width;
  },
});

export { createCanvas };
