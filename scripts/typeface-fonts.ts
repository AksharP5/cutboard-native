import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { upstreamFaces } from "../oracle/typeface-browser";

const root = resolve(import.meta.dir, "..");
const assets = join(root, "upstream/excalidraw/scripts/woff2/assets");
// Of two faces whose ranges share a character, CSS uses the one declared last. Xiaolai's hundreds of slices are
// loaded from the whole font, which holds the same characters.
const isRegular = (face: (typeof upstreamFaces)[number]) => face.family !== "Assistant" || face.descriptors.weight === "400";
const web = Object.values(Object.groupBy(upstreamFaces.filter(face => face.family !== "Xiaolai" && isRegular(face)), face => face.family))
  .flatMap(faces => faces!.toReversed())
  .map(face => ({ family: face.family, path: face.uri, unicodeRange: face.descriptors.unicodeRange }));
const faces = [
  ...web,
  { family: "Xiaolai", path: join(assets, "Xiaolai-Regular.ttf") },
  { family: "Liberation Full", path: join(assets, "LiberationSans-Regular-2048.ttf") },
  { family: "Noto Emoji", path: join(assets, "NotoEmoji-Regular-2048.ttf") },
  // The interface's heavier text; upstream's canvas only has regular.
  ...upstreamFaces.filter(face => !isRegular(face)).map(face => ({ family: basename(face.uri, ".woff2").replace("-", " "), path: face.uri })),
];
const scratch = mkdtempSync(join(tmpdir(), "typeface-fonts-"));
try {
  const plan = join(scratch, "plan.json");
  writeFileSync(plan, JSON.stringify({
    faces, collection: join(root, "assets/fonts/bundled.ttc"), table: join(root, "app/typeface/bundled.blood"),
  }));
  const run = Bun.spawnSync(["uv", "run", "-q", join(root, "scripts/typeface-fonts.py"), plan], { stdout: "inherit", stderr: "inherit" });
  if (!run.success) throw new Error("Packing the fonts failed");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
