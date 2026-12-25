import { mkdir, mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

/** Existing local layout host used by Mermaid import and browser reference tests. */
export function chromiumExecutable(): string | null {
  const folders = (process.env.PATH ?? "").split(delimiter);
  return ["chromium", "chromium-browser", "google-chrome"].flatMap(name => folders.map(folder => join(folder, name))).find(existsSync) ?? null;
}

export async function chromiumScratchDirectory(executable: string, prefix: string) {
  // Snap has a private /tmp and cannot read fixtures under hidden home directories.
  const base = executable.startsWith("/snap/bin/") ? join(homedir(), "snap", basename(executable), "common") : tmpdir();
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, prefix));
}
