import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";

const root = fileURLToPath(new URL("../", import.meta.url));
const upstream = join(root, "upstream/excalidraw");
const generatedAssets = ["assets/icons", "assets/fonts", "assets/browser-page.html", "src/tools_generated.rs", "src/properties_generated.rs", "engine/cursor-hint-lifecycle.generated.ts", "engine/dimension-lifecycle.generated.ts", "engine/freehand-lifecycle.generated.ts", "engine/touch-lifecycle.generated.ts"];

async function run(command: string[], cwd = upstream) {
  const process = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    process.exited, new Response(process.stdout).text(), new Response(process.stderr).text(),
  ]);
  if (status) throw new Error(`${command.join(" ")} failed (${status}): ${[stderr.trim(), stdout.trim()].filter(Boolean).join("\n")}`);
  return stdout.trim();
}

const git = (...args: string[]) => run(["git", ...args]);

export function nativeReviewRequired(paths: readonly string[]) {
  return paths.filter((path) =>
    /^packages\/excalidraw\/(actions|components|renderer|scene|data|fonts|locales|lasso|eraser|css)\//.test(path)
    // Top-level controllers include history, clipboard, snapping and viewport.
    || /^packages\/excalidraw\/[^/]+\.tsx?$/.test(path)
    || /^packages\/(element|history|common|math|fractional-indexing|utils|laser-pointer)\/src\//.test(path)
    || /^scripts\/woff2\/assets\//.test(path));
}

const generatedManifestSchema = z.array(z.string().regex(
  /^(?:assets\/icons\/[^/.][^/]*\.svg|assets\/fonts\/(?:font-\d+\.ttf|catalog\.json|metrics\.json|LICENSES\.txt)|assets\/browser-page\.html|src\/(?:tools|properties)_generated\.rs|engine\/(?:cursor-hint|dimension|freehand|touch)-lifecycle\.generated\.ts)$/,
)).max(1000).refine(paths => new Set(paths).size === paths.length, "Duplicate generated output paths");

type AssetFile = { bytes: Buffer; mode: number };
type AssetDirectory = { mode: number; dev: number; ino: number };
type AssetSnapshot = { files: Map<string, AssetFile>; directories: Map<string, AssetDirectory> };

function parentPaths(path: string) {
  const parents = [];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    parents.unshift(parent);
    if (parent === ".") return parents;
  }
}

async function assetFile(projectRoot: string, path: string): Promise<AssetFile | undefined> {
  const info = await lstat(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return;
  if (!info.isFile()) throw new Error(`Generated output is not a regular file: ${path}`);
  return { bytes: await readFile(join(projectRoot, path)), mode: info.mode & 0o7777 };
}

export async function snapshotGeneratedAssets(projectRoot: string): Promise<AssetSnapshot> {
  const snapshot: AssetSnapshot = { files: new Map(), directories: new Map() };
  const directory = async (path: string) => {
    const info = await lstat(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!info) return;
    if (!info.isDirectory()) throw new Error(`Generated output parent is not a directory: ${path}`);
    snapshot.directories.set(path, { mode: info.mode & 0o7777, dev: info.dev, ino: info.ino });
  };
  const visit = async (path: string) => {
    const info = await lstat(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!info) return;
    if (info.isDirectory()) {
      await directory(path);
      for (const name of await readdir(join(projectRoot, path))) await visit(`${path}/${name}`);
    } else {
      const file = await assetFile(projectRoot, path);
      if (file) snapshot.files.set(path, file);
    }
  };
  for (const path of generatedAssets) {
    for (const parent of parentPaths(path)) await directory(parent);
    await visit(path);
  }
  return snapshot;
}

export async function restoreGeneratedAssets(projectRoot: string, before: AssetSnapshot, generated: AssetSnapshot, manifest: unknown) {
  // Only this attempt's declared outputs may be removed. Other new files remain user-owned.
  const paths = generatedManifestSchema.parse(manifest);
  const equal = (a: AssetFile | undefined, b: AssetFile | undefined) =>
    a === b || !!a && !!b && a.mode === b.mode && a.bytes.equals(b.bytes);
  const failures: unknown[] = [];
  const blocked = new Set<string>();
  const blockedPath = (path: string) => [...blocked].some(parent => parent === "." || path === parent || path.startsWith(`${parent}/`));
  // Inspect ancestors first, before reading or writing any descendants through a changed parent.
  for (const path of [...new Set([...before.directories.keys(), ...generated.directories.keys(), ...paths.flatMap(parentPaths)])].sort((a, b) => a.length - b.length)) {
    if (blockedPath(path)) continue;
    try {
      const current = await lstat(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      const expected = generated.directories.get(path);
      if (current ? !current.isDirectory() || !expected || current.dev !== expected.dev || current.ino !== expected.ino || (current.mode & 0o7777) !== expected.mode : !!expected) {
        throw new Error(`Generated directory changed after generation; preserved it: ${path}`);
      }
    } catch (error) { blocked.add(path); failures.push(error); }
  }
  for (const path of new Set([...before.files.keys(), ...paths])) {
    if (blockedPath(path)) continue;
    try {
      const original = before.files.get(path), expected = generated.files.get(path), current = await assetFile(projectRoot, path);
      if (equal(current, original)) continue;
      if (!equal(current, expected)) throw new Error(`Generated output changed after generation; preserved it: ${path}`);
      if (original) {
        await mkdir(dirname(join(projectRoot, path)), { recursive: true });
        await writeFile(join(projectRoot, path), original.bytes);
        await chmod(join(projectRoot, path), original.mode);
      } else if (current) await unlink(join(projectRoot, path));
    } catch (error) { failures.push(error); }
  }
  for (const [path, original] of [...before.directories].reverse()) {
    if (blockedPath(path)) continue;
    try {
      await mkdir(join(projectRoot, path), { recursive: true });
      await chmod(join(projectRoot, path), original.mode);
    } catch (error) { failures.push(error); }
  }
  for (const path of [...generated.directories.keys()].reverse()) {
    if (!blockedPath(path) && !before.directories.has(path) && generatedAssets.includes(path)) {
      await rmdir(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") failures.push(error);
      });
    }
  }
  if (failures.length) throw new AggregateError(failures, "Generated-asset rollback needs manual review; conflicting files were preserved");
}

export async function assertGeneratedAssetsClean(projectRoot: string) {
  const dirty = await run(["git", "status", "--porcelain", "--untracked-files=all", "--ignored", "--", ...generatedAssets], projectRoot);
  if (dirty) throw new Error(`Generated assets have local changes. Commit or preserve them before updating upstream:\n${dirty}`);
}

async function main() {
  const mode = Bun.argv[2] ?? "check";
  if (mode !== "check" && mode !== "update") throw new Error("Usage: bun run scripts/upstream.ts check | update [ref]");
  const original = await git("rev-parse", "HEAD");
  if (await git("status", "--porcelain")) throw new Error("The upstream submodule has changes. Preserve them before checking or updating the pin.");
  if (mode === "update") await assertGeneratedAssetsClean(root);
  await run([process.execPath, "run", "scripts/cursor-hint-lifecycle.ts", "--check"], root);

  await git("fetch", "--depth=100", "origin", "master");
  const target = await git("rev-parse", "--verify", `${Bun.argv[3] ?? "origin/master"}^{commit}`);
  const changed = original === target ? [] : (await git("diff", "--name-only", original, target)).split("\n").filter(Boolean);
  console.log(JSON.stringify({ pinned: original, latest: target, changedFiles: changed.length,
    nativeReviewRequired: nativeReviewRequired(changed), updateAvailable: original !== target }, null, 2));

  if (mode === "update" && target !== original) {
    const before = await snapshotGeneratedAssets(root);
    const temporary = await mkdtemp(join(tmpdir(), "cutboard-upstream-"));
    const manifestPath = join(temporary, "generated.json");
    let generated: AssetSnapshot | undefined;
    try {
      await git("checkout", "--detach", target);
      await run([process.execPath, "run", "assets:generate", "--manifest", manifestPath], root);
      generated = await snapshotGeneratedAssets(root);
      await run(["bun", "run", "typecheck"], root);
      // The pin advances only when the native adapter still imports and renders
      // real scenes. New interaction features still need human review above.
      const result = await run(["bun", "run", "test"], root);
      if (result) console.log(result);
      await run(["cargo", "test", "--locked"], root);
      console.log(`Upstream pin updated to ${target}. Review native changes and commit the submodule pointer.`);
    } catch (error) {
      const failures: unknown[] = [];
      try { await git("checkout", "--detach", original); } catch (failure) { failures.push(failure); }
      try {
        const manifest = await readFile(manifestPath, "utf8").catch((failure: NodeJS.ErrnoException) => {
          if (failure.code !== "ENOENT") throw failure;
          return undefined;
        });
        // A failed generator provides no proof of which bytes it wrote. Preserve every
        // changed output as a conflict instead of treating catch-time user edits as ours.
        if (manifest) await restoreGeneratedAssets(root, before, generated ?? before, JSON.parse(manifest));
      } catch (failure) { failures.push(failure); }
      if (failures.length) throw new AggregateError([error, ...failures], `Compatibility checks failed; rollback of ${original} needs manual review`);
      throw new Error(`Compatibility checks failed; restored upstream pin ${original}`, { cause: error });
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}

if (import.meta.main) await main();
