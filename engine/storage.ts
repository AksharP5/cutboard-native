import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export async function atomicWrite(path: string, body: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(body); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } finally {
    await unlink(temporary).catch(error => { if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error; });
  }
}

/** Serialize short local preference/catalog updates across document daemons. */
export async function withFileLock<T>(path: string, operation: () => Promise<T>) {
  const { claimDocument } = await import("./ownership");
  const deadline = Date.now() + 5000;
  let release: (() => Promise<void>) | undefined;
  while (!release) {
    try { release = await claimDocument(path); }
    catch (error) {
      const busy = error !== null && typeof error === "object" && "code" in error && error.code === "DOCUMENT_BUSY";
      if (!busy || Date.now() >= deadline) throw error;
      await Bun.sleep(10);
    }
  }
  try { return await operation(); } finally { await release(); }
}
