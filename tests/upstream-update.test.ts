import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assertGeneratedAssetsClean, nativeReviewRequired } from "../scripts/upstream";

test("upstream review includes native history, clipboard, selection and shared engine dependencies", () => {
  const source = [
    "packages/excalidraw/history.ts", "packages/excalidraw/clipboard.ts", "packages/excalidraw/snapping.ts",
    "packages/excalidraw/lasso/utils.ts", "packages/excalidraw/components/App.clipboard.ts",
    "packages/excalidraw/locales/en.json", "packages/element/src/embeddable.ts",
    "packages/excalidraw/css/styles.scss", "packages/excalidraw/components/Spinner.scss",
    "packages/laser-pointer/src/index.ts", "packages/fractional-indexing/src/index.ts",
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
    await expect(assertGeneratedAssetsClean(directory)).resolves.toBeUndefined();
    await writeFile(join(directory, "src/main.rs"), "unrelated work in progress");
    await expect(assertGeneratedAssetsClean(directory)).resolves.toBeUndefined();

    const icon = "assets/icons/rectangle.svg";
    await writeFile(join(directory, icon), "custom icon");
    await expect(assertGeneratedAssetsClean(directory)).rejects.toThrow(icon);
    expect(await readFile(join(directory, icon), "utf8")).toBe("custom icon");
    await git("add", "--", icon);
    await expect(assertGeneratedAssetsClean(directory)).rejects.toThrow(icon);
    expect(await readFile(join(directory, icon), "utf8")).toBe("custom icon");
    await git("restore", "--staged", "--worktree", "--", icon);

    for (const path of ["assets/browser-page.html", "engine/cursor-hint-lifecycle.generated.ts"]) {
      await writeFile(join(directory, path), "local generated changes");
      await expect(assertGeneratedAssetsClean(directory)).rejects.toThrow(path);
      expect(await readFile(join(directory, path), "utf8")).toBe("local generated changes");
      await git("restore", "--worktree", "--", path);
    }

    for (const name of ["local-font.ttf", "private-note.log"]) {
      const path = join(directory, "assets/fonts", name);
      await writeFile(path, "keep this local file");
      await expect(assertGeneratedAssetsClean(directory)).rejects.toThrow(name);
      expect(await readFile(path, "utf8")).toBe("keep this local file");
      await rm(path);
    }

    const tools = "src/tools_generated.rs";
    await rm(join(directory, tools));
    await expect(assertGeneratedAssetsClean(directory)).rejects.toThrow(tools);
    expect(await Bun.file(join(directory, tools)).exists()).toBe(false);
    await git("restore", "--worktree", "--", tools);
    await expect(assertGeneratedAssetsClean(directory)).resolves.toBeUndefined();
    expect(await readFile(join(directory, "src/main.rs"), "utf8")).toBe("unrelated work in progress");
    expect(await git("rev-parse", "HEAD")).toBe(original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
