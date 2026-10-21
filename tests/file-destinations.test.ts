import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { claimDocument } from "../engine/ownership";
import { recoveryJournalPath } from "../engine/protocol";

async function fixture(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-destinations-"));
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

const rectangle = (id: string) => ({ id, type: "rectangle", x: 40, y: 50, width: 100, height: 80 });

test("saved copies and editable exports preserve orphaned recovery even with force", async () => {
  await fixture(async directory => {
    const path = join(directory, "recover.excalidraw");
    const recovered = await DocumentStore.open(path);
    await recovered.execute("create_elements", { elements: [rectangle("recover-me")] });
    await recovered.persistRecovery();
    const journal = await readFile(recoveryJournalPath(path), "utf8");
    const source = await DocumentStore.open(join(directory, "source.excalidraw"));
    await source.execute("create_elements", { elements: [rectangle("source")] });
    const before = await source.execute("get_scene");
    for (const params of [{ path }, { path, force: true }]) {
      await assert.rejects(source.execute("save", params), { code: "RECOVERY_EXISTS" });
    }
    await assert.rejects(new DocumentStore().execute("save", { path, force: true }), { code: "RECOVERY_EXISTS" });
    await assert.rejects(source.execute("export_file", { format: "excalidraw", path }), { code: "RECOVERY_EXISTS" });
    expect(await readFile(recoveryJournalPath(path), "utf8")).toBe(journal);
    expect(await Bun.file(path).exists()).toBe(false);
    expect(await source.execute("get_scene")).toEqual(before);
    const reopened = await DocumentStore.open(path);
    expect(reopened.document.elements.map(element => element.id)).toEqual(["recover-me"]);
    expect(reopened.recovery?.diskConflict).toBe(false);
  });
});

test("exports and first saves respect live owners and editable export collision checks", async () => {
  await fixture(async directory => {
    const target = join(directory, "owned.excalidraw");
    const source = await DocumentStore.open(join(directory, "source.excalidraw"));
    await source.execute("create_elements", { elements: [rectangle("source"), rectangle("other")] });
    const before = await source.execute("get_scene");
    const release = await claimDocument(target);
    try {
      for (const format of ["excalidraw", "png", "svg"]) {
        await assert.rejects(source.execute("export_file", { format, path: target }), { code: "DOCUMENT_BUSY" });
      }
      await assert.rejects(new DocumentStore().execute("save", { path: target, force: true }), { code: "DOCUMENT_BUSY" });
      expect(await Bun.file(target).exists()).toBe(false);
    } finally { await release(); }
    const exported = await source.execute("export_file", { format: "excalidraw", path: target, ids: ["source"] });
    expect(exported).toMatchObject({ path: target, format: "excalidraw" });
    const bytes = await readFile(target, "utf8");
    expect(JSON.parse(bytes).elements.map((element: { id: string }) => element.id)).toEqual(["source"]);
    await assert.rejects(source.execute("export_file", { format: "excalidraw", path: target }), { code: "FILE_CONFLICT" });
    await assert.rejects(source.execute("export_file", { format: "png", path: target }), { code: "FILE_CONFLICT" });
    expect(await readFile(target, "utf8")).toBe(bytes);
    expect(await source.execute("get_scene")).toEqual(before);
    await source.execute("save", { path: target, force: true });
    expect(JSON.parse(await readFile(target, "utf8")).elements).toHaveLength(2);
  });
});

test("image exports keep their own paths while direct and aliased drawing outputs are protected", async () => {
  await fixture(async directory => {
    const path = join(directory, "drawing.excalidraw");
    const source = await DocumentStore.open(path);
    await source.execute("create_elements", { elements: [rectangle("source")] });
    await source.execute("save");
    await source.execute("create_elements", { elements: [rectangle("unsaved")] });
    await source.persistRecovery();
    const bytes = await readFile(path, "utf8"), journal = await readFile(recoveryJournalPath(path), "utf8");
    const before = await source.execute("get_state");
    const release = await claimDocument(path);
    try {
      const alias = join(directory, "alias.png");
      await symlink(path, alias);
      for (const target of [path, alias]) {
        await assert.rejects(source.execute("export_file", { format: "excalidraw", path: target }), { code: "FILE_CONFLICT" });
      }
      for (const format of ["png", "svg"] as const) {
        const output = join(directory, `drawing.${format}`);
        for (let repeat = 0; repeat < 2; repeat++) {
          expect(await source.execute("export_file", { format, path: output })).toMatchObject({ path: output, format });
        }
        expect((await Bun.file(output).bytes()).length).toBeGreaterThan(100);
      }
    } finally { await release(); }
    expect(await readFile(path, "utf8")).toBe(bytes);
    expect(await readFile(recoveryJournalPath(path), "utf8")).toBe(journal);
    expect(await source.execute("get_state")).toEqual(before);
  });
});
