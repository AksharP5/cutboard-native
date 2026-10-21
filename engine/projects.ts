import { link, lstat, mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, extname, join, resolve } from "node:path";
import { serializeDocument } from "./files";
import { claimDocument } from "./ownership";
import { EngineError, recoveryJournalPath } from "./protocol";
import { getDefaultAppState } from "./upstream";

export function isProjectMethod(method: string): method is "project_list" | "project_create" | "page_create" {
  return method === "project_list" || method === "project_create" || method === "page_create";
}

/** Filesystem operations never change the document attached to the caller. */
export async function projectCommand(method: "project_list" | "project_create" | "page_create", input: string) {
  const absolute = resolve(input);
  try {
    if (method === "project_list") {
      const path = await realpath(absolute);
      const entries = await readdir(path, { withFileTypes: true });
      const pages = entries.filter(entry => entry.isFile() && extname(entry.name).toLowerCase() === ".excalidraw")
        .map(entry => ({ name: entry.name, path: join(path, entry.name) }))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return { path, pages };
    }
    const path = join(await realpath(dirname(absolute)), basename(absolute));
    if (method === "project_create") {
      await mkdir(path, { mode: 0o700 });
      return { path };
    }
    if (extname(path).toLowerCase() !== ".excalidraw") throw new EngineError("INVALID_PARAMS", "A page path must end in .excalidraw.");
    const release = await claimDocument(path);
    try {
      const recovery = await lstat(recoveryJournalPath(path)).catch(error => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      if (recovery) throw new EngineError("RECOVERY_EXISTS", `A recovery journal exists for ${path}. Open and recover that drawing before reusing its path.`);
      const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(serializeDocument([], getDefaultAppState(), {}));
        await file.sync();
        await link(temporary, path);
      } finally {
        await file.close();
        await unlink(temporary);
      }
      return { path };
    } finally { await release(); }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "EEXIST") throw new EngineError("FILE_EXISTS", `Path already exists: ${absolute}`);
      if (error.code === "ENOENT") throw new EngineError("NOT_FOUND", `Path or parent directory does not exist: ${absolute}`);
      if (error.code === "ENOTDIR") throw new EngineError("NOT_DIRECTORY", `Project path or parent is not a directory: ${absolute}`);
    }
    throw error;
  }
}
