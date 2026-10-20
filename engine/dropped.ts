import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { MIME_TYPES } from "@excalidraw/common";
import { getTEXtChunk } from "@excalidraw/excalidraw/data/image";
import { importDocument, importLibrary } from "./files";
import { normalizeAsset } from "./assets";

/** A scene-bearing image opens as a drawing; ordinary image pixels are inserted. */
export async function inspectDroppedFile(input: string) {
  const path = resolve(input), info = await stat(path);
  if (!info.isFile()) throw new Error("Drop a drawing, library, or image file");
  const extension = extname(path).toLowerCase();
  if (extension === ".excalidrawlib") {
    await importLibrary(path);
    return { kind: "library" as const, path };
  }
  if ([".excalidraw", ".json"].includes(extension)) {
    await importDocument(path);
    return { kind: "scene" as const, path };
  }
  if (extension === ".png") {
    const metadata = await getTEXtChunk(Bun.file(path));
    if (metadata?.keyword === MIME_TYPES.excalidraw) {
      await importDocument(path);
      return { kind: "scene" as const, path };
    }
  }
  if (extension === ".svg" && (await Bun.file(path).text()).includes(`payload-type:${MIME_TYPES.excalidraw}`)) {
    await importDocument(path);
    return { kind: "scene" as const, path };
  }
  await normalizeAsset(Buffer.from(await Bun.file(path).arrayBuffer()), "image");
  return { kind: "image" as const, path };
}
