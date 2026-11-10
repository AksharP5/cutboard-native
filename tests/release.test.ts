import { expect, test } from "bun:test";
import { chmod, link, lstat, readFile, readdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { releaseManifestSchema, stageRelease, verifyRelease } from "../scripts/release";
import { releaseFixture } from "./fixtures/release";

test("staging seals a complete independent runtime and reuses it without changing published files", async () => {
  const fixture = await releaseFixture();
  try {
    await fixture.write("package.json", JSON.stringify({ type: "module", patchedDependencies: { "dependency@1": "patches/dependency.patch" } }));
    await fixture.write("patches/dependency.patch", "checked-in dependency fix");
    await symlink("dependency", join(fixture.sourceRoot, "node_modules/alias"));
    await link(join(fixture.sourceRoot, "assets/icon.svg"), join(fixture.sourceRoot, "assets/same-icon.svg"));
    const release = await stageRelease(fixture);
    expect(release.root).toBe(join(fixture.releasesRoot, release.releaseId));
    expect(release.manifest.engineIdentity).toEqual(fixture.identity);
    expect(release.manifest.files.map(file => file.path)).toContain("node_modules/alias/index.js");
    expect(await readFile(join(release.root, "patches/dependency.patch"), "utf8")).toBe("checked-in dependency fix");
    for (const path of ["LICENSE", "LICENSE-APACHE", "THIRD_PARTY_NOTICES.md", "vendor/GPUI.md", "upstream/excalidraw/LICENSE"]) expect(await readFile(join(release.root, path), "utf8")).toBe(`${path} fixture\n`);
    for (const path of ["bin/bun", "target/release/cutboard-native", "browser/host.py", "upstream/excalidraw/packages"]) {
      expect((await lstat(join(release.root, path))).isSymbolicLink()).toBe(false);
    }
    expect((await lstat(release.root)).mode & 0o777).toBe(0o555);
    const executable = await lstat(join(release.root, "bin/bun"));
    expect(executable.mode & 0o777).toBe(0o555);
    expect([executable.dev, executable.ino]).not.toEqual([(await lstat(process.execPath)).dev, (await lstat(process.execPath)).ino]);
    const icon = await lstat(join(release.root, "assets/icon.svg")), duplicate = await lstat(join(release.root, "assets/same-icon.svg"));
    expect([icon.mode & 0o777, icon.nlink, duplicate.nlink]).toEqual([0o444, 1, 1]);
    expect(icon.ino).not.toBe(duplicate.ino);
    const manifestPath = join(release.root, "cutboard-release.json"), before = await lstat(manifestPath);
    expect(await stageRelease(fixture)).toEqual(release);
    const after = await lstat(manifestPath);
    expect([after.ino, after.ctimeMs, after.mode]).toEqual([before.ino, before.ctimeMs, before.mode]);
    await fixture.write("patches/dependency.patch", "later dependency fix");
    const patched = await stageRelease(fixture);
    expect(patched.releaseId).not.toBe(release.releaseId);
    expect(await readFile(join(release.root, "patches/dependency.patch"), "utf8")).toBe("checked-in dependency fix");
    for (const path of ["LICENSE", "LICENSE-APACHE", "THIRD_PARTY_NOTICES.md", "vendor/GPUI.md", "upstream/excalidraw/LICENSE"]) expect(await readFile(join(release.root, path), "utf8")).toBe(`${path} fixture\n`);
    await fixture.write("assets/icon.svg", "changed source bytes");
    expect(await readFile(join(release.root, "assets/icon.svg"), "utf8")).toContain("<svg");
    expect(await verifyRelease(release.root)).toEqual(release.manifest);
    expect(releaseManifestSchema.safeParse({ ...release.manifest, files: [{ ...release.manifest.files[0], path: "a\0b" }] }).success).toBe(false);
  } finally { await fixture.cleanup(); }
}, 20_000);

test("source links cannot escape the checkout or introduce file or directory cycles", async () => {
  const fixture = await releaseFixture();
  const target = join(fixture.sourceRoot, "assets/link");
  try {
    await writeFile(join(fixture.directory, "outside"), "outside source");
    await symlink(join(fixture.directory, "outside"), target);
    await expect(stageRelease(fixture)).rejects.toThrow("escapes source root");
    await unlink(target);
    await symlink("link", target);
    await expect(stageRelease(fixture)).rejects.toThrow("link cycle");
    await unlink(target);
    await symlink(".", target);
    await expect(stageRelease(fixture)).rejects.toThrow("directory cycle");
    expect(await readdir(fixture.releasesRoot)).toEqual([]);
  } finally { await fixture.cleanup(); }
});

test("failed native validation and source edits during staging preserve every published release", async () => {
  const fixture = await releaseFixture();
  try {
    const release = await stageRelease(fixture);
    await fixture.native("", { protocol: 1, fingerprint: "0".repeat(64) });
    await expect(stageRelease(fixture)).rejects.toThrow("Native executable does not match");
    await fixture.native(`import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(join(fixture.sourceRoot, "assets/icon.svg"))}, 'mutated during probe');`);
    await expect(stageRelease(fixture)).rejects.toThrow("Runtime inventory changed");
    expect(await readdir(fixture.releasesRoot)).toEqual([release.releaseId]);
    expect(await verifyRelease(release.root)).toEqual(release.manifest);
  } finally { await fixture.cleanup(); }
}, 20_000);

test("atomic publication never replaces an existing empty read-only destination", async () => {
  const fixture = await releaseFixture();
  try {
    await fixture.native(`import {readFileSync,mkdirSync} from 'node:fs'; import {join} from 'node:path'; const manifest=JSON.parse(readFileSync('cutboard-release.json','utf8')); mkdirSync(join(${JSON.stringify(fixture.releasesRoot)},manifest.releaseId),{mode:0o555});`);
    await expect(stageRelease(fixture)).rejects.toThrow();
    const entries = await readdir(fixture.releasesRoot);
    expect(entries).toHaveLength(1);
    const existing = join(fixture.releasesRoot, entries[0]!);
    expect(entries[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(await readdir(existing)).toEqual([]);
    expect((await lstat(existing)).mode & 0o777).toBe(0o555);
  } finally { await fixture.cleanup(); }
}, 15_000);

test("reuse rejects hardlinked or modified releases without rewriting the existing tree", async () => {
  const fixture = await releaseFixture();
  try {
    const release = await stageRelease(fixture);
    const path = join(release.root, "assets/icon.svg"), bytes = await readFile(path);
    await link(path, join(fixture.directory, "external-hardlink"));
    await expect(verifyRelease(release.root)).rejects.toThrow("hardlinks");
    await expect(stageRelease(fixture)).rejects.toThrow("hardlinks");
    await unlink(join(fixture.directory, "external-hardlink"));
    const manifestPath = join(release.root, "cutboard-release.json");
    await link(manifestPath, join(fixture.directory, "manifest-hardlink"));
    await expect(verifyRelease(release.root)).rejects.toThrow("without hardlinks");
    await unlink(join(fixture.directory, "manifest-hardlink"));
    await chmod(path, 0o644); await writeFile(path, "tampered"); await chmod(path, 0o444);
    const modified = await lstat(path);
    await expect(stageRelease(fixture)).rejects.toThrow("Runtime inventory changed");
    expect(await readFile(path, "utf8")).toBe("tampered");
    expect((await lstat(path)).ctimeMs).toBe(modified.ctimeMs);
    await chmod(path, 0o644); await writeFile(path, bytes); await chmod(path, 0o444);
    if (process.getuid?.() !== 0) {
      await chmod(fixture.releasesRoot, 0o555);
      // Unchanged sources reuse the verified release without staging a copy.
      expect(await stageRelease(fixture)).toEqual(release);
      await fixture.write("assets/icon.svg", "changed source bytes");
      await expect(stageRelease(fixture)).rejects.toThrow();
      expect(await verifyRelease(release.root)).toEqual(release.manifest);
      await chmod(fixture.releasesRoot, 0o700);
    }
    expect(await readdir(fixture.releasesRoot)).toEqual([release.releaseId]);
  } finally { await fixture.cleanup(); }
}, 20_000);

test("identity probes bound output and inherited descendant pipes", async () => {
  const fixture = await releaseFixture();
  let descendant: number | undefined;
  try {
    await fixture.native("console.log('x'.repeat(16385));");
    await expect(stageRelease(fixture)).rejects.toThrow("output exceeds");
    const childScript = join(fixture.directory, "owned-descendant.ts"), marker = join(fixture.directory, "descendant.pid");
    await writeFile(childScript, "setTimeout(()=>{},30000);\n");
    await fixture.native(`import {writeFileSync} from 'node:fs'; const child=Bun.spawn([${JSON.stringify(process.execPath)},${JSON.stringify(childScript)}],{stdin:'ignore',stdout:'inherit',stderr:'inherit'}); writeFileSync(${JSON.stringify(marker)},String(child.pid)); child.unref();`);
    const started = performance.now();
    await expect(stageRelease(fixture)).rejects.toThrow("timed out after 5 seconds");
    expect(performance.now() - started).toBeLessThan(8500);
    descendant = Number(await readFile(marker, "utf8"));
    const command = await readFile(`/proc/${descendant}/cmdline`, "utf8");
    expect(command.split("\0")).toContain(childScript);
    process.kill(descendant, "SIGKILL"); descendant = undefined;
    expect(await readdir(fixture.releasesRoot)).toEqual([]);
  } finally {
    if (!descendant && await Bun.file(join(fixture.directory, "descendant.pid")).exists()) descendant = Number(await readFile(join(fixture.directory, "descendant.pid"), "utf8"));
    if (descendant) {
      const command = await readFile(`/proc/${descendant}/cmdline`, "utf8").catch(() => "");
      if (command.split("\0").includes(join(fixture.directory, "owned-descendant.ts"))) process.kill(descendant, "SIGKILL");
    }
    await fixture.cleanup();
  }
}, 15_000);
