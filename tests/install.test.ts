import { expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installApp } from "../scripts/install";
import { verifyRelease } from "../scripts/release";
import { releaseFixture } from "./fixtures/release";

test("the installed launcher pins a sealed release, preserves argv and publishes upgrades without changing the old runtime", async () => {
  const fixture = await releaseFixture("cutboard-install-$`%'quotes-");
  const binDir = join(fixture.directory, "bin '$`%"), dataHome = join(fixture.directory, "data");
  const run = async (launcher: string, args: string[]) => {
    const child = Bun.spawn([launcher, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(stderr);
    return JSON.parse(stdout) as unknown;
  };
  try {
    const installed = await installApp({ ...fixture, binDir, dataHome });
    const launcher = await readFile(installed.launcher, "utf8");
    expect(launcher).toContain(installed.releaseId);
    expect(launcher).not.toContain(fixture.sourceRoot);
    expect(await run(installed.launcher, ["help", "quote'\"$`%\\"])).toEqual(["help", "quote'\"$`%\\"]);
    const file = join(fixture.directory, "Drawing '$`%.excalidraw");
    await writeFile(file, "drawing fixture");
    expect(await run(installed.launcher, [file])).toEqual(["--file", file, "gui"]);
    if (Bun.which("desktop-file-validate")) {
      const check = Bun.spawn(["desktop-file-validate", installed.desktop], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(check.stdout).text(), new Response(check.stderr).text(), check.exited]);
      if (code !== 0) throw new Error(`${stdout}${stderr}`);
    }
    expect((await installApp({ ...fixture, binDir, dataHome })).root).toBe(installed.root);
    await fixture.write("assets/icon.svg", "new release asset");
    const upgrade = await installApp({ ...fixture, binDir, dataHome });
    expect(upgrade.releaseId).not.toBe(installed.releaseId);
    expect(await readFile(upgrade.launcher, "utf8")).toContain(upgrade.releaseId);
    expect(await readFile(join(installed.root, "assets/icon.svg"), "utf8")).toContain("<svg");
    expect(await run(join(installed.root, "bin/bun"), [join(installed.root, "agent/cli.ts"), "old runtime remains usable"])).toEqual(["old runtime remains usable"]);
  } finally { await fixture.cleanup(); }
}, 30_000);

test("desktop database failure after staging leaves the previously published launcher and runtime intact", async () => {
  const fixture = await releaseFixture("cutboard-install-refresh-");
  const binDir = join(fixture.directory, "bin"), dataHome = join(fixture.directory, "data");
  try {
    const installed = await installApp({ ...fixture, binDir, dataHome });
    const before = await lstat(installed.launcher), bytes = await readFile(installed.launcher);
    await fixture.write("assets/icon.svg", "next release asset");
    const failureBin = join(fixture.directory, "failing-refresh");
    await mkdir(failureBin);
    await writeFile(join(failureBin, "update-desktop-database"), "#!/bin/sh\nexit 9\n", { mode: 0o700 });
    const child = Bun.spawn([process.execPath, "-e", `const {installApp}=await import(${JSON.stringify(new URL("../scripts/install.ts", import.meta.url).href)}); await installApp(${JSON.stringify({ sourceRoot: fixture.sourceRoot, binDir, dataHome })});`], {
      env: { ...process.env, PATH: failureBin }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const [, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(code).not.toBe(0); expect(stderr).toContain("update-desktop-database failed");
    const after = await lstat(installed.launcher);
    expect([after.ino, after.mode]).toEqual([before.ino, before.mode]);
    expect(await readFile(installed.launcher)).toEqual(bytes);
    expect(await verifyRelease(installed.root)).toEqual(installed.manifest);
  } finally { await fixture.cleanup(); }
}, 20_000);

test("a failed release stage preserves the existing launcher before changing desktop integration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-install-failure-"));
  const binDir = join(directory, "bin"), dataHome = join(directory, "data"), sourceRoot = join(directory, "missing-source");
  const launcher = join(binDir, "cutboard-native"), original = "#!/bin/sh\n# Cutboard Native managed launcher\nexec /original/release/bin/bun /original/release/agent/cli.ts \"$@\"\n";
  try {
    await mkdir(binDir);
    await writeFile(launcher, original);
    await chmod(launcher, 0o755);
    const before = await lstat(launcher);
    await expect(installApp({ sourceRoot, binDir, dataHome })).rejects.toThrow();
    expect(await readFile(launcher, "utf8")).toBe(original);
    const after = await lstat(launcher);
    expect([after.ino, after.mode]).toEqual([before.ino, before.mode]);
    expect(await Bun.file(join(dataHome, "applications/dev.akshar.CutboardNative.desktop")).exists()).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("installation rejects unrelated files and symlink targets before staging a runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-install-ownership-"));
  const binDir = join(directory, "bin"), dataHome = join(directory, "data"), sourceRoot = join(directory, "missing-source");
  const launcher = join(binDir, "cutboard-native");
  try {
    await mkdir(binDir);
    await writeFile(launcher, "unrelated launcher");
    await expect(installApp({ sourceRoot, binDir, dataHome })).rejects.toThrow(`unrelated installation file: ${launcher}`);
    expect(await readFile(launcher, "utf8")).toBe("unrelated launcher");
    await rm(launcher);
    const target = join(directory, "private-target");
    await writeFile(target, "# Cutboard Native managed launcher\nprivate target");
    await symlink(target, launcher);
    await expect(installApp({ sourceRoot, binDir, dataHome })).rejects.toThrow(`unrelated installation file: ${launcher}`);
    expect((await lstat(launcher)).isSymbolicLink()).toBe(true);
    expect(await readFile(target, "utf8")).toBe("# Cutboard Native managed launcher\nprivate target");
    await rm(launcher);
    await writeFile(launcher, "# Cutboard Native managed launcher\noriginal");
    const icon = join(dataHome, "icons/hicolor/scalable/apps/cutboard-native.svg");
    await mkdir(dirname(icon), { recursive: true });
    await writeFile(icon, "unrelated icon");
    await expect(installApp({ sourceRoot, binDir, dataHome })).rejects.toThrow(`unrelated installation file: ${icon}`);
    expect(await readFile(icon, "utf8")).toBe("unrelated icon");
    expect(await readFile(launcher, "utf8")).toBe("# Cutboard Native managed launcher\noriginal");
    expect(await Bun.file(join(dataHome, "cutboard-native/releases")).exists()).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
