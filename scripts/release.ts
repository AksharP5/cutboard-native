import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getSystemErrorName } from "node:util";
import { dlopen, FFIType, ptr, read } from "bun:ffi";
import { z } from "zod";
import { dependencyPatchPaths, runtimeIdentitySchema } from "../engine/runtime-identity";

const manifestName = "cutboard-release.json";
// License and attribution files travel with every installed copy.
const noticePaths = ["LICENSE", "LICENSE-APACHE", "THIRD_PARTY_NOTICES.md", "vendor/GPUI.md", "upstream/excalidraw/LICENSE"];
const runtimePaths = ["engine", "agent", "upstream/excalidraw/packages", "node_modules", "assets", "browser", "package.json", "bun.lock", "tsconfig.json", ...noticePaths];
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const fileSchema = z.object({
  path: z.string().min(1).refine(path => !path.includes("\0") && !isAbsolute(path) && path.split("/").every(part => part !== "" && part !== "." && part !== ".."), "Expected a relative inventory path"),
  sha256: digest, size: z.number().int().nonnegative(), executable: z.boolean(),
}).strict();
export const releaseManifestSchema = z.object({
  version: z.literal(1), releaseId: digest, engineIdentity: runtimeIdentitySchema,
  files: z.array(fileSchema).min(1),
}).strict().superRefine((manifest, context) => {
  if (manifest.files.some((file, index) => index > 0 && manifest.files[index - 1]!.path >= file.path)) {
    context.addIssue({ code: "custom", message: "Release inventory must have unique, sorted paths" });
  }
  if (manifest.releaseId !== releaseId(manifest.engineIdentity, manifest.files)) {
    context.addIssue({ code: "custom", message: "Release ID does not match its inventory" });
  }
});
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
type ReleaseFile = z.infer<typeof fileSchema>;
type SourceFile = ReleaseFile & { source: string };
type Inventory = { directories: string[]; files: ReleaseFile[] };
export type StageReleaseOptions = { sourceRoot: string; releasesRoot: string; bunPath?: string; nativePath?: string };

function releaseId(engineIdentity: ReleaseManifest["engineIdentity"], files: readonly ReleaseFile[]) {
  return createHash("sha256").update(JSON.stringify({ version: 1, engineIdentity, files })).digest("hex");
}

function contains(root: string, path: string) {
  const suffix = relative(root, path);
  return suffix === "" || suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

async function hashFile(path: string) {
  const hash = createHash("sha256"), reader = Bun.file(path).stream().getReader();
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength; hash.update(chunk.value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  return { sha256: hash.digest("hex"), size };
}

/** Resolve every link component so even an outside-and-back link chain is rejected. */
async function resolveSource(root: string, input: string) {
  let path = root;
  const remaining = relative(root, input).split(sep).filter(Boolean), links = new Set<string>();
  if (!contains(root, input)) throw new Error(`Runtime link escapes source root: ${input}`);
  while (remaining.length) {
    path = join(path, remaining.shift()!);
    const info = await lstat(path);
    if (!info.isSymbolicLink()) continue;
    if (links.has(path)) throw new Error(`Runtime link cycle: ${path}`);
    links.add(path);
    const target = resolve(dirname(path), await readlink(path));
    if (!contains(root, target)) throw new Error(`Runtime link escapes source root: ${path}`);
    remaining.unshift(...relative(root, target).split(sep).filter(Boolean)); path = root;
  }
  return path;
}

function addParents(directories: Set<string>, path: string) {
  for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) directories.add(parent);
}

async function sourceInventory(root: string, bunPath: string, nativePath: string) {
  const files: SourceFile[] = [], directories = new Set<string>();
  const visit = async (source: string, path: string, ancestors: ReadonlySet<string>) => {
    let info = await lstat(source);
    if (info.isSymbolicLink()) { source = await resolveSource(root, source); info = await lstat(source); }
    if (info.isDirectory()) {
      if (ancestors.has(source)) throw new Error(`Runtime directory cycle: ${path}`);
      directories.add(path); addParents(directories, path);
      const next = new Set(ancestors); next.add(source);
      for (const name of (await readdir(source)).sort()) await visit(join(source, name), join(path, name), next);
      return;
    }
    if (!info.isFile()) throw new Error(`Unsupported runtime file: ${path}`);
    files.push({ path, ...await hashFile(source), executable: Boolean(info.mode & 0o111), source });
    addParents(directories, path);
  };
  for (const path of [...runtimePaths, ...dependencyPatchPaths(root)]) await visit(await resolveSource(root, join(root, path)), path, new Set());
  // These explicitly named artifacts may live outside the checkout.
  for (const [input, path] of [[bunPath, "bin/bun"], [nativePath, "target/release/cutboard-native"]] as const) {
    const source = await realpath(input), info = await lstat(source);
    if (!info.isFile() || !(info.mode & 0o111)) throw new Error(`Runtime executable is missing or not executable: ${input}`);
    files.push({ path, ...await hashFile(source), executable: true, source }); addParents(directories, path);
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { directories: [...directories].sort(), files };
}

async function inventory(root: string, sealed: boolean): Promise<Inventory> {
  const files: ReleaseFile[] = [], directories: string[] = [];
  const visit = async (path: string) => {
    const absolute = join(root, path), info = await lstat(absolute);
    if (info.isSymbolicLink()) throw new Error(`Release contains a symbolic link: ${path}`);
    if (info.isDirectory()) {
      if (sealed && (info.mode & 0o7777) !== 0o555) throw new Error(`Release directory permissions changed: ${path || "."}`);
      if (path) directories.push(path);
      for (const name of (await readdir(absolute)).sort()) {
        if (!path && name === manifestName) continue;
        await visit(join(path, name));
      }
      return;
    }
    if (!info.isFile()) throw new Error(`Unsupported release file: ${path}`);
    if (info.nlink !== 1) throw new Error(`Release file has external hardlinks: ${path}`);
    const executable = Boolean(info.mode & 0o111);
    if (sealed && (info.mode & 0o7777) !== (executable ? 0o555 : 0o444)) throw new Error(`Release file permissions changed: ${path}`);
    files.push({ path, ...await hashFile(absolute), executable });
  };
  await visit("");
  return { directories: directories.sort(), files: files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
}

function publicInventory(source: Awaited<ReturnType<typeof sourceInventory>>): Inventory {
  return { directories: source.directories, files: source.files.map(({ source: _source, ...file }) => file) };
}

function requireInventory(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Runtime inventory changed during staging or release verification");
}

/** Verify a published release without changing any of its files or permissions. */
export async function verifyRelease(root: string, expected?: ReleaseManifest): Promise<ReleaseManifest> {
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Release root must be a real directory");
  const manifestInfo = await lstat(join(root, manifestName));
  if (!manifestInfo.isFile() || manifestInfo.nlink !== 1 || (manifestInfo.mode & 0o7777) !== 0o444) throw new Error("Release manifest must be a read-only regular file without hardlinks");
  const manifest = releaseManifestSchema.parse(JSON.parse(await readFile(join(root, manifestName), "utf8")));
  if (basename(root) !== manifest.releaseId) throw new Error("Release directory does not match its content ID");
  if (expected) requireInventory(manifest, expected);
  requireInventory((await inventory(root, true)).files, manifest.files);
  return manifest;
}

async function probe(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  const output = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const chunks: Uint8Array[] = []; let size = 0;
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) return Buffer.concat(chunks).toString("utf8");
      size += chunk.value.byteLength;
      if (size > 16_384) throw new Error("Release identity probe output exceeds 16 KiB");
      chunks.push(chunk.value);
    }
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const [stdout, stderr, code] = await Promise.race([
      Promise.all([output(readers[0]!), output(readers[1]!), child.exited]),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Release identity probe timed out after 5 seconds")), 5000); }),
    ]);
    if (code !== 0) throw new Error(`Release identity probe exited ${code}: ${stderr.trim()}`);
    return runtimeIdentitySchema.parse(JSON.parse(stdout));
  } finally {
    if (timeout) clearTimeout(timeout);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    await Promise.allSettled(readers.map(reader => reader.cancel()));
  }
}

function publish(source: string, destination: string) {
  const libc = dlopen("libc.so.6", {
    renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    __errno_location: { args: [], returns: FFIType.ptr },
  });
  try {
    const from = Buffer.from(`${source}\0`), to = Buffer.from(`${destination}\0`);
    if (libc.symbols.renameat2(-100, ptr(from), -100, ptr(to), 1) === 0) return true;
    const errno = read.i32(libc.symbols.__errno_location()!);
    if (errno === 17) return false;
    throw Object.assign(new Error(`Atomic release publication failed: ${getSystemErrorName(-errno)}`), { code: getSystemErrorName(-errno) });
  } finally { libc.close(); }
}

async function removeStaging(root: string, owner: { dev: number; ino: number }) {
  const info = await lstat(root);
  if (!info.isDirectory() || info.dev !== owner.dev || info.ino !== owner.ino) throw new Error("Refusing to clean a replaced staging directory");
  const writable = async (path: string) => {
    if (!(await lstat(path)).isDirectory()) return;
    await chmod(path, 0o700);
    for (const name of await readdir(path)) await writable(join(path, name));
  };
  await writable(root); await rm(root, { recursive: true });
}

/** Reuse a verified identical release, or copy, validate and atomically publish one immutable runtime; never update a launcher. */
export async function stageRelease(options: StageReleaseOptions) {
  if (process.platform !== "linux") throw new Error("Atomic release staging requires Linux renameat2");
  for (const path of [options.sourceRoot, options.releasesRoot, options.bunPath, options.nativePath]) {
    if (path?.includes("\0")) throw new Error("Release paths must not contain null characters");
  }
  const sourceRoot = await realpath(options.sourceRoot);
  const bunPath = resolve(options.bunPath ?? process.execPath), nativePath = resolve(options.nativePath ?? join(sourceRoot, "target/release/cutboard-native"));
  await mkdir(options.releasesRoot, { recursive: true, mode: 0o700 });
  const releasesRoot = await realpath(options.releasesRoot);
  if (runtimePaths.some(path => contains(join(sourceRoot, path), releasesRoot))) throw new Error("Releases must be staged outside the copied runtime trees");
  const source = await sourceInventory(sourceRoot, bunPath, nativePath), expected = publicInventory(source);
  const manifestFor = (engineIdentity: ReleaseManifest["engineIdentity"]) =>
    releaseManifestSchema.parse({ version: 1, releaseId: releaseId(engineIdentity, expected.files), engineIdentity, files: expected.files });
  // Unchanged sources name an existing release. It passed native validation when published with these exact bytes.
  const candidate = manifestFor(await probe([bunPath, "engine/runtime-identity.ts"], sourceRoot));
  const existing = join(releasesRoot, candidate.releaseId);
  const found = await lstat(existing).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (found) {
    return { root: existing, releaseId: candidate.releaseId, manifest: await verifyRelease(existing, candidate) };
  }
  const staging = await mkdtemp(join(releasesRoot, ".staging-")), owner = await lstat(staging);
  let published = false, failure: unknown;
  try {
    for (const path of expected.directories) await mkdir(join(staging, path), { recursive: true, mode: 0o700 });
    for (const file of source.files) {
      const target = join(staging, file.path);
      await copyFile(file.source, target, constants.COPYFILE_FICLONE);
      await chmod(target, file.executable ? 0o700 : 0o600);
    }
    requireInventory(await inventory(staging, false), expected);
    const engineIdentity = await probe([join(staging, "bin/bun"), "engine/runtime-identity.ts"], staging);
    const manifest = manifestFor(engineIdentity);
    await writeFile(join(staging, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    const nativeIdentity = await probe([join(staging, "target/release/cutboard-native"), "--engine-identity", "--help"], staging);
    if (JSON.stringify(nativeIdentity) !== JSON.stringify(engineIdentity)) throw new Error("Native executable does not match the staged engine identity; rebuild it before installation");
    requireInventory(publicInventory(await sourceInventory(sourceRoot, bunPath, nativePath)), expected);
    requireInventory(await inventory(staging, false), expected);
    for (const file of manifest.files) await chmod(join(staging, file.path), file.executable ? 0o555 : 0o444);
    await chmod(join(staging, manifestName), 0o444);
    for (const path of [...expected.directories].sort((a, b) => b.length - a.length)) await chmod(join(staging, path), 0o555);
    await chmod(staging, 0o555);
    const root = join(releasesRoot, manifest.releaseId);
    if (publish(staging, root)) published = true;
    else await verifyRelease(root, manifest);
    return { root, releaseId: manifest.releaseId, manifest };
  } catch (error) { failure = error; throw error; }
  finally {
    if (!published) {
      try { await removeStaging(staging, owner); }
      catch (cleanup) { if (failure) throw new AggregateError([failure, cleanup], "Release staging and cleanup failed"); throw cleanup; }
    }
  }
}
