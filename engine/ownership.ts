import { dlopen, read } from "bun:ffi";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { EngineError, editableDocumentPath, runtimeDirectory } from "./protocol";

const libc = dlopen("libc.so.6", {
  flock: { args: ["i32", "i32"], returns: "i32" },
  __errno_location: { args: [], returns: "ptr" },
});

/** The kernel owns lifetime and crash recovery; the lock inode is never removed. */
export async function claimDocument(path: string, socket?: string) {
  const filePath = editableDocumentPath(path), directory = runtimeDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) throw new EngineError("UNSAFE_OWNERSHIP_DIRECTORY", `Document lock directory must be owned by this user with mode 0700: ${directory}`);
  const lockPath = join(directory, `document-${createHash("sha256").update(filePath).digest("hex")}.lock`);
  const lock = await open(lockPath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const entry = await lock.stat();
    if (!entry.isFile() || entry.nlink !== 1 || entry.uid !== process.getuid?.() || (entry.mode & 0o777) !== 0o600) throw new EngineError("UNSAFE_DOCUMENT_LOCK", `Document lock must be owned by this user with mode 0600: ${lockPath}`);
    if (libc.symbols.flock(lock.fd, 2 | 4) !== 0) {
      const errno = read.i32(libc.symbols.__errno_location()!);
      throw new EngineError(errno === 11 ? "DOCUMENT_BUSY" : "DOCUMENT_LOCK_FAILED", errno === 11 ? `Document is already open in another engine: ${filePath}. Close it before saving a copy over it.` : `Cannot lock document ${filePath} (errno ${errno}).`);
    }
    await lock.truncate(0);
    await lock.writeFile(JSON.stringify({ filePath, pid: process.pid, socket: socket ?? null }));
    let released = false;
    return async () => { if (!released) { released = true; await lock.close(); } };
  } catch (error) { await lock.close(); throw error; }
}
