import { mkdir, mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

/** Existing local layout host used by Mermaid import and browser reference tests. */
export function chromiumExecutable(): string | null {
  return Bun.which("chromium") ?? Bun.which("chromium-browser") ?? Bun.which("google-chrome");
}

export async function chromiumScratchDirectory(executable: string, prefix: string) {
  // Snap has a private /tmp and cannot read fixtures under hidden home directories.
  const base = executable.startsWith("/snap/bin/") ? join(homedir(), "snap", basename(executable), "common") : tmpdir();
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, prefix));
}
