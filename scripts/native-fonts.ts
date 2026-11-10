import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { decompress } from "wawoff2";
import { FONT_FAMILY } from "@excalidraw/common";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { applyBrowserTextBehavior } from "../engine/text.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "upstream/excalidraw");
const output = join(root, "assets/fonts");
const uv = Bun.which("uv");
if (!uv) throw new Error("Font generation requires uv. It runs pinned fontTools in an isolated environment.");
const directories: Record<string, string> = { "Comic Shanns": "ComicShanns", "Lilita One": "Lilita", "Liberation Sans": "Liberation" };
const check = Bun.argv.includes("--check");

/** Hash file names, relative to each listed path, and bytes. A missing path hashes like an empty directory. */
async function fingerprint(paths: readonly string[]) {
  const hash = createHash("sha256");
  for (const path of paths) {
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    const files = info?.isDirectory()
      ? (await readdir(path, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()
      : info ? [path] : [];
    hash.update(`${files.length}\0`);
    for (const file of files) {
      const bytes = await readFile(file);
      hash.update(`${relative(path, file)}:${bytes.length}:`).update(bytes);
    }
  }
  return hash.digest("hex");
}

const version = Bun.spawn(["git", "-C", source, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
const upstreamCommit = (await new Response(version.stdout).text()).trim();
if (await version.exited !== 0) throw new Error(await new Response(version.stderr).text());
// Generation takes minutes, so skip it while inputs and outputs match the last successful run.
const stampPath = join(root, "target/native-fonts.json");
const inputs = { upstreamCommit, bun: Bun.version, FONT_FAMILY, files: await fingerprint([
  "scripts/native-fonts.ts", "scripts/native-fonts.py", "scripts/native-fonts.py.lock", "engine/text.ts", "bun.lock",
  "upstream/excalidraw/packages/excalidraw/fonts", "upstream/excalidraw/scripts/woff2/assets",
].map(path => join(root, path))) };
const previous = await readFile(stampPath, "utf8").catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (!check && previous === JSON.stringify({ inputs, outputs: await fingerprint([output]) })) process.exit(0);

const temporary = await mkdtemp(join(tmpdir(), "cutboard-fonts-"));
await mkdir(join(root, "assets"), { recursive: true });
const staged = await mkdtemp(join(root, "assets/.fonts-stage-"));
try {
  const jobs = [];
  for (const [upstreamFamily, id] of Object.entries(FONT_FAMILY)) {
    const files = upstreamFamily === "Helvetica"
      ? ["scripts/woff2/assets/LiberationSans-Regular.ttf"]
      : (await readdir(join(source, "packages/excalidraw/fonts", directories[upstreamFamily] ?? upstreamFamily)))
        .filter((name) => name.endsWith(".woff2") && name.includes("Regular"))
        .sort().map((name) => `packages/excalidraw/fonts/${directories[upstreamFamily] ?? upstreamFamily}/${name}`);
    if (!files.length) throw new Error(`No regular upstream font files for ${upstreamFamily}`);
    const sources = [];
    const directory = join(temporary, String(id));
    await mkdir(directory);
    for (const [index, path] of files.entries()) {
      const bytes = new Uint8Array(await Bun.file(join(source, path)).arrayBuffer());
      const target = join(directory, `${index}.ttf`);
      await writeFile(target, path.endsWith(".woff2") ? await decompress(bytes) : bytes);
      sources.push({ path: target, source: path, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
    jobs.push({ id, upstreamFamily, family: `Cutboard Native ${upstreamFamily}`, output: `font-${id}.ttf`, sources });
  }
  const plan = join(temporary, "plan.json");
  await writeFile(plan, JSON.stringify({ upstreamCommit, source, output: staged, jobs }));
  const process = Bun.spawn([uv, "run", "--locked", "--script", join(root, "scripts/native-fonts.py"), plan], {
    cwd: root, stdout: "inherit", stderr: "inherit", env: { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), SOURCE_DATE_EPOCH: "0" },
  });
  if (await process.exited !== 0) throw new Error("Native font generation failed. Generated output must not be published until this command succeeds.");
  const context = applyBrowserTextBehavior(createCanvas(1, 1).getContext("2d"));
  for (const job of jobs) {
    if (!GlobalFonts.registerFromPath(join(staged, job.output), job.family)) throw new Error(`Cannot measure generated font ${job.family}`);
  }
  const texts = ["Hello WWW iii AV To fi ffi", "Žluťoučký kůň Ελληνικά Привет"];
  const probes = jobs.flatMap(({ id, family }) => [...texts, ...(id === FONT_FAMILY.Excalifont ? ["汉字中文"] : [])].map((text) => {
    context.font = `20px "${family}"`;
    return { id, text, width: context.measureText(text).width };
  }));
  await writeFile(join(staged, "metrics.json"), `${JSON.stringify({ fontSize: 20, probes }, null, 2)}\n`);
  if (check) {
    for (const name of await readdir(staged)) {
      const current = Bun.file(join(output, name));
      if (!(await current.exists()) || !Buffer.from(await current.arrayBuffer()).equals(Buffer.from(await Bun.file(join(staged, name)).arrayBuffer()))) {
        throw new Error(`Generated native font asset differs: ${name}. Run bun scripts/native-fonts.ts and review the change.`);
      }
    }
  } else {
    const generated = await fingerprint([staged]);
    // Identical output keeps its timestamps, so Cargo does not rebuild the native app.
    if (generated !== await fingerprint([output])) {
      const backup = `${staged}.previous`;
      const hadOutput = await rename(output, backup).then(() => true).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      });
      try { await rename(staged, output); }
      catch (error) { if (hadOutput) await rename(backup, output); throw error; }
      if (hadOutput) await rm(backup, { recursive: true });
    }
    await mkdir(dirname(stampPath), { recursive: true });
    await writeFile(stampPath, JSON.stringify({ inputs, outputs: generated }));
  }
} finally { await rm(temporary, { recursive: true, force: true }); await rm(staged, { recursive: true, force: true }); }
