import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { parseDocument } from "../engine/files";
import { claimDocument } from "../engine/ownership";
import { projectCommand } from "../engine/projects";
import { commandManifest, parseParams, recoveryJournalPath } from "../engine/protocol";

async function fixture(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-projects-"));
  const previous = { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
  process.env.XDG_RUNTIME_DIR = join(directory, "run");
  process.env.XDG_STATE_HOME = join(directory, "state");
  try { await run(directory); }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
}

test("project commands expose strict filesystem inputs and create ordinary source-readable pages", async () => {
  for (const method of ["project_list", "project_create", "page_create"] as const) {
    expect(commandManifest().some(command => command.name === method)).toBe(true);
    for (const input of [{ path: "" }, { path: "bad\0path" }, { path: "\ud800" }, { path: "ok", extra: true }]) {
      expect(() => parseParams(method, input)).toThrow();
    }
  }
  await fixture(async directory => {
    const project = join(directory, "Local sketches 日本"), alias = join(directory, "alias");
    expect(await projectCommand("project_create", project)).toEqual({ path: project });
    expect((await lstat(project)).mode & 0o777).toBe(0o700);
    await symlink(project, alias);
    const first = join(project, "A page.excalidraw"), second = join(project, "二.EXCALIDRAW");
    expect(await projectCommand("page_create", join(alias, "A page.excalidraw"))).toEqual({ path: first });
    await projectCommand("page_create", second);
    const blank = parseDocument(JSON.parse(await readFile(first, "utf8")));
    expect(blank).toMatchObject({ type: "excalidraw", elements: [], files: {} });
    expect(blank.appState.viewBackgroundColor).toBe("#ffffff");
    expect((await lstat(first)).mode & 0o777).toBe(0o600);
    await writeFile(join(project, "notes.txt"), "not a page");
    await mkdir(join(project, "folder.excalidraw"));
    await symlink(first, join(project, "linked.excalidraw"));
    expect(await projectCommand("project_list", alias)).toEqual({ path: await realpath(project), pages: [
      { name: "A page.excalidraw", path: first }, { name: "二.EXCALIDRAW", path: second },
    ] });
    expect((await readdir(project)).some(name => name.endsWith(".tmp"))).toBe(false);
  });
});

test("exclusive page/folder creation preserves existing content and allows exactly one competing creator", async () => {
  await fixture(async directory => {
    const project = join(directory, "project");
    await projectCommand("project_create", project);
    await assert.rejects(projectCommand("project_create", project), { code: "FILE_EXISTS" });
    const page = join(project, "page.excalidraw");
    const attempts = await Promise.allSettled([projectCommand("page_create", page), projectCommand("page_create", page)]);
    expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await writeFile(page, "user bytes");
    await assert.rejects(projectCommand("page_create", page), { code: "FILE_EXISTS" });
    await assert.rejects(projectCommand("project_create", page), { code: "FILE_EXISTS" });
    expect(await readFile(page, "utf8")).toBe("user bytes");
    const folder = join(project, "folder.excalidraw");
    await mkdir(folder);
    await assert.rejects(projectCommand("page_create", folder), { code: "FILE_EXISTS" });
    await assert.rejects(projectCommand("page_create", join(project, "wrong.png")), { code: "INVALID_PARAMS" });
    await assert.rejects(projectCommand("page_create", join(project, "missing/page.excalidraw")), { code: "NOT_FOUND" });
    await assert.rejects(projectCommand("project_list", page), { code: "NOT_DIRECTORY" });
    expect((await readdir(project)).sort()).toEqual(["folder.excalidraw", "page.excalidraw"]);
  });
});

test("an absent-on-disk live drawing and an orphaned recovery journal cannot be replaced by a new page", async () => {
  await fixture(async directory => {
    const page = join(directory, "live.excalidraw"), release = await claimDocument(page);
    try {
      await assert.rejects(projectCommand("page_create", page), { code: "DOCUMENT_BUSY" });
      expect(await Bun.file(page).exists()).toBe(false);
    } finally { await release(); }
    const journal = recoveryJournalPath(page);
    await mkdir(dirname(journal), { recursive: true });
    await writeFile(journal, "recover this unsaved drawing");
    await assert.rejects(projectCommand("page_create", page), { code: "RECOVERY_EXISTS" });
    expect(await readFile(journal, "utf8")).toBe("recover this unsaved drawing");
    expect(await Bun.file(page).exists()).toBe(false);
    await rm(journal);
    expect(await projectCommand("page_create", page)).toEqual({ path: page });
  });
});
