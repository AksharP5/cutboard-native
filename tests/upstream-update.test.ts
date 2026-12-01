import { expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rejects } from "node:assert/strict";
import { createElement } from "react";
import { TOOLS } from "@excalidraw/excalidraw/components/Tools";
import { renderToStaticMarkup } from "react-dom/server";
import { tools } from "../engine/protocol";
import { toolAssetContents, writeToolAssets } from "../scripts/generate-assets";
import { assertGeneratedAssetsClean, nativeReviewRequired, restoreGeneratedAssets, snapshotGeneratedAssets } from "../scripts/upstream";

test("upstream review includes native history, clipboard, selection and shared engine dependencies", () => {
  const source = [
    "packages/history/src/history.ts", "packages/excalidraw/clipboard.ts", "packages/excalidraw/snapping.ts",
    "packages/excalidraw/lasso/utils.ts", "packages/excalidraw/components/App.clipboard.ts",
    "packages/excalidraw/locales/en.json", "packages/element/src/embeddable.ts",
    "packages/excalidraw/css/styles.scss", "packages/excalidraw/components/Spinner.scss",
    "packages/laser-pointer/src/index.ts", "packages/fractional-indexing/src/index.ts",
    "scripts/woff2/assets/LiberationSans-Regular.ttf", "scripts/woff2/assets/NotoEmoji-Regular.ttf",
  ];
  expect(nativeReviewRequired([...source,
    "packages/excalidraw/tests/clipboard.test.tsx", "packages/element/tests/embeddable.test.ts", "README.md",
  ])).toEqual(source);
});

test("update preflight preserves modified, staged, deleted and untracked generated assets while allowing unrelated edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-upstream-update-"));
  const git = async (...args: string[]) => {
    const child = Bun.spawn(["git", ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
    const [status, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (status) throw new Error(error || output);
    return output.trim();
  };
  try {
    await git("init", "-q");
    const files = {
      ".gitignore": "*.log\n",
      "assets/icons/rectangle.svg": "original icon",
      "assets/fonts/font-5.ttf": "original font",
      "assets/browser-page.html": "original browser page",
      "engine/cursor-hint-lifecycle.generated.ts": "original cursor-hint lifecycle",
      "engine/dimension-lifecycle.generated.ts": "original numeric dimension lifecycle",
      "engine/freehand-lifecycle.generated.ts": "original freehand lifecycle",
      "engine/touch-lifecycle.generated.ts": "original touch lifecycle",
      "src/tools_generated.rs": "original tools",
      "src/main.rs": "original application",
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), content);
    }
    await git("add", ".");
    await git("-c", "user.name=Cutboard Test", "-c", "user.email=cutboard-test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
    const original = await git("rev-parse", "HEAD");
    await assertGeneratedAssetsClean(directory);
    await writeFile(join(directory, "src/main.rs"), "unrelated work in progress");
    await assertGeneratedAssetsClean(directory);

    const icon = "assets/icons/rectangle.svg";
    await writeFile(join(directory, icon), "custom icon");
    await rejects(assertGeneratedAssetsClean(directory), new RegExp(icon));
    expect(await readFile(join(directory, icon), "utf8")).toBe("custom icon");
    await git("add", "--", icon);
    await rejects(assertGeneratedAssetsClean(directory), new RegExp(icon));
    expect(await readFile(join(directory, icon), "utf8")).toBe("custom icon");
    await git("restore", "--staged", "--worktree", "--", icon);

    for (const path of ["assets/browser-page.html", "engine/cursor-hint-lifecycle.generated.ts", "engine/dimension-lifecycle.generated.ts", "engine/freehand-lifecycle.generated.ts", "engine/touch-lifecycle.generated.ts"]) {
      await writeFile(join(directory, path), "local generated changes");
      await rejects(assertGeneratedAssetsClean(directory), new RegExp(path));
      expect(await readFile(join(directory, path), "utf8")).toBe("local generated changes");
      await git("restore", "--worktree", "--", path);
    }

    for (const name of ["local-font.ttf", "private-note.log"]) {
      const path = join(directory, "assets/fonts", name);
      await writeFile(path, "keep this local file");
      await rejects(assertGeneratedAssetsClean(directory), new RegExp(name));
      expect(await readFile(path, "utf8")).toBe("keep this local file");
      await rm(path);
    }

    const tools = "src/tools_generated.rs";
    await rm(join(directory, tools));
    await rejects(assertGeneratedAssetsClean(directory), new RegExp(tools));
    expect(await Bun.file(join(directory, tools)).exists()).toBe(false);
    await git("restore", "--worktree", "--", tools);
    await assertGeneratedAssetsClean(directory);
    expect(await readFile(join(directory, "src/main.rs"), "utf8")).toBe("unrelated work in progress");
    expect(await git("rev-parse", "HEAD")).toBe(original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("generated tools reject source/command drift and retain a future source magic-frame entry once", () => {
  const extra = { icon: createElement("svg", { "data-source": "new-tool" }) };
  expect(() => toolAssetContents({ ...TOOLS, futuretool: extra })).toThrow("Source only: futuretool");
  expect(() => toolAssetContents(TOOLS, tools.filter(tool => tool !== "rectangle"))).toThrow("Source only: rectangle");
  const outputs = toolAssetContents({ ...TOOLS, magicframe: { ...extra, toggle: true } });
  expect(outputs.get("assets/icons/magicframe.svg")).toBe(renderToStaticMarkup(extra.icon));
  const generated = outputs.get("src/tools_generated.rs")!;
  expect([...generated.split("pub const TOOL_SHORTCUTS")[0]!.matchAll(/^    \("magicframe",/gm)]).toHaveLength(1);
  expect(generated).toContain('("rectangle", "R", "2")');
  expect(generated).toContain('("autoshape", "Shift+X", "")');
  expect(generated).toContain('("image", "", "9")');
  expect(generated).toContain('pub const TOGGLE_TOOLS: &[&str] = &["hand", "eraser", "magicframe"]');
  for (const theme of ["light", "dark"]) {
    expect(outputs.get(`assets/icons/action-group-${theme}.svg`)).toContain("<svg");
    expect(outputs.get(`assets/icons/action-ungroup-${theme}.svg`)).toContain("<svg");
  }
});

test("asset checks and regeneration preserve unchanged output bytes and timestamps, reject stale/missing files, and forward check-only child commands", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-assets-check-"));
  const root = new URL("../", import.meta.url).pathname;
  const outputs = toolAssetContents();
  const childScripts = ["cursor-hint-lifecycle.ts", "dimension-lifecycle.ts", "freehand-lifecycle.ts", "touch-lifecycle.ts", "browser-page.ts", "native-fonts.ts"];
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, "--tsconfig-override", join(directory, "tsconfig.json"), join(directory, "scripts/generate-assets.ts"), ...args], { cwd: directory, stdout: "pipe", stderr: "pipe" });
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { status, stdout, stderr };
  };
  try {
    await mkdir(join(directory, "scripts")); await mkdir(join(directory, "engine"));
    await symlink(join(root, "node_modules"), join(directory, "node_modules"));
    const config = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8"));
    config.compilerOptions.baseUrl = root;
    await writeFile(join(directory, "tsconfig.json"), JSON.stringify(config));
    await writeFile(join(directory, "scripts/generate-assets.ts"), await readFile(new URL("../scripts/generate-assets.ts", import.meta.url)));
    await writeFile(join(directory, "engine/protocol.ts"), `export const tools = ${JSON.stringify(tools)} as const;`);
    for (const script of childScripts) {
      await writeFile(join(directory, "scripts", script), `import {appendFile} from 'node:fs/promises'; if(JSON.stringify(Bun.argv.slice(2))!=='["--check"]')throw Error('Expected check-only child'); await appendFile(${JSON.stringify(join(directory, "checks.log"))},${JSON.stringify(`${script}\n`)});`);
    }
    await writeToolAssets(directory, outputs, false);
    const stamps = await Promise.all([...outputs.keys()].map(async path => [path, (await lstat(join(directory, path))).mtimeMs] as const));
    const checked = await run("--check");
    expect(checked.status).toBe(0); expect(checked.stderr).toBe("");
    expect((await readFile(join(directory, "checks.log"), "utf8")).trim().split("\n")).toEqual(childScripts);
    for (const [path, stamp] of stamps) {
      expect(await readFile(join(directory, path), "utf8")).toBe(outputs.get(path)!);
      expect((await lstat(join(directory, path))).mtimeMs).toBe(stamp);
    }
    // Rewriting identical outputs would force Cargo to rebuild the native app.
    await writeToolAssets(directory, outputs, false);
    for (const [path, stamp] of stamps) expect((await lstat(join(directory, path))).mtimeMs).toBe(stamp);
    const icon = "assets/icons/rectangle.svg";
    await writeFile(join(directory, icon), "stale, preserve this edit");
    await rejects(writeToolAssets(directory, outputs, true), /assets\/icons\/rectangle\.svg/);
    expect(await readFile(join(directory, icon), "utf8")).toBe("stale, preserve this edit");
    await writeToolAssets(directory, outputs, false);
    await rm(join(directory, icon));
    await rejects(writeToolAssets(directory, outputs, true), /assets\/icons\/rectangle\.svg/);
    expect(await Bun.file(join(directory, icon)).exists()).toBe(false);
    const invalid = await run("--not-a-real-option");
    expect(invalid.status).not.toBe(0); expect(invalid.stderr).toContain("Usage:");
    await writeFile(join(directory, "engine/protocol.ts"), `export const tools = ${JSON.stringify(tools.filter(tool => tool !== "rectangle"))} as const;`);
    const drifted = await run();
    expect(drifted.status).not.toBe(0); expect(drifted.stderr).toContain("tool inventory differs");
    // The mismatch must fail before any child generator or asset write runs.
    expect((await readFile(join(directory, "checks.log"), "utf8")).trim().split("\n")).toEqual(childScripts);
    expect(await Bun.file(join(directory, icon)).exists()).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function assetFixture() {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-assets-rollback-"));
  for (const [path, content] of Object.entries({
    "assets/icons/rectangle.svg": "original icon", "assets/icons/custom.svg": "keep custom icon",
    "assets/fonts/font-1.ttf": "original font", "assets/fonts/custom-license.txt": "keep custom license",
    "src/tools_generated.rs": "original tools", "src/main.rs": "user source",
    "engine/dimension-lifecycle.generated.ts": "original numeric dimension lifecycle",
    "engine/freehand-lifecycle.generated.ts": "original freehand lifecycle",
    "engine/touch-lifecycle.generated.ts": "original touch lifecycle",
  })) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  await chmod(join(directory, "assets/icons/rectangle.svg"), 0o640);
  await chmod(join(directory, "assets/fonts"), 0o2770);
  return directory;
}

const candidateOutputs = ["assets/icons/rectangle.svg", "assets/icons/new-tool.svg", "assets/fonts/font-123.ttf", "src/tools_generated.rs", "engine/dimension-lifecycle.generated.ts", "engine/freehand-lifecycle.generated.ts", "engine/touch-lifecycle.generated.ts"];

test("completed-generation rollback restores exact original files and removes only candidate-created declared outputs", async () => {
  const directory = await assetFixture();
  try {
    const before = await snapshotGeneratedAssets(directory);
    for (const path of candidateOutputs) await writeFile(join(directory, path), "candidate");
    await rm(join(directory, "assets/fonts/custom-license.txt"));
    await chmod(join(directory, "assets/fonts"), 0o700);
    const generated = await snapshotGeneratedAssets(directory);
    await writeFile(join(directory, "assets/icons/user-note.txt"), "new user content");
    await writeFile(join(directory, "src/main.rs"), "unrelated edit during verification");
    await restoreGeneratedAssets(directory, before, generated, candidateOutputs);
    for (const [path, file] of before.files) {
      expect(Buffer.from(await readFile(join(directory, path))).equals(file.bytes)).toBe(true);
      expect((await lstat(join(directory, path))).mode & 0o7777).toBe(file.mode);
    }
    expect(await Bun.file(join(directory, "assets/icons/new-tool.svg")).exists()).toBe(false);
    expect(await Bun.file(join(directory, "assets/fonts/font-123.ttf")).exists()).toBe(false);
    expect((await lstat(join(directory, "assets/fonts"))).mode & 0o7777).toBe(0o2770);
    expect(await readFile(join(directory, "assets/icons/user-note.txt"), "utf8")).toBe("new user content");
    expect(await readFile(join(directory, "src/main.rs"), "utf8")).toBe("unrelated edit during verification");
    await rejects(restoreGeneratedAssets(directory, before, generated, ["../user.txt"]));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("rollback preserves post-generation files, changed parent directories and unproven partial-failure outputs", async () => {
  for (const kind of ["file", "directory-mode", "parent-symlink", "partial"] as const) {
    const directory = await assetFixture();
    try {
      const icon = join(directory, "assets/icons/rectangle.svg");
      const before = await snapshotGeneratedAssets(directory);
      await writeFile(icon, "candidate");
      await writeFile(join(directory, "assets/icons/new-tool.svg"), "candidate");
      const generated = await snapshotGeneratedAssets(directory);
      if (kind === "file" || kind === "partial") {
        await writeFile(icon, "user edit after generation");
        if (kind === "partial") await writeFile(join(directory, "assets/icons/new-tool.svg"), "user file, never generated");
      } else if (kind === "directory-mode") await chmod(join(directory, "assets/icons"), 0o1755);
      else {
        await rename(join(directory, "assets/icons"), join(directory, "retained-icons"));
        await mkdir(join(directory, "outside"));
        await writeFile(join(directory, "outside/rectangle.svg"), "candidate");
        await symlink(join(directory, "outside"), join(directory, "assets/icons"));
      }
      // An incomplete generation has only the original snapshot as proven ownership evidence.
      await rejects(restoreGeneratedAssets(directory, before, kind === "partial" ? before : generated, candidateOutputs), /manual review/);
      expect(await readFile(icon, "utf8")).toBe(kind === "file" || kind === "partial" ? "user edit after generation" : "candidate");
      if (kind === "directory-mode") expect((await lstat(join(directory, "assets/icons"))).mode & 0o7777).toBe(0o1755);
      if (kind === "parent-symlink") expect((await lstat(join(directory, "assets/icons"))).isSymbolicLink()).toBe(true);
      if (kind === "partial") expect(await readFile(join(directory, "assets/icons/new-tool.svg"), "utf8")).toBe("user file, never generated");
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
});
