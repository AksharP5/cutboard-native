import { expect, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssetStore, assetImportSchema } from "../engine/assets.ts";

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><path d="M10 10h60v20H10z"/></svg>');
const input = assetImportSchema.parse({
  title: "Fixture logo", entity: "Fixture project", kind: "logo",
  assetUrl: "https://fixture.example/logo.svg", sourcePageUrl: "https://fixture.example/brand",
  sourceKind: "official", rationale: "The source page identifies this exact project mark.",
});
const download = async (url: string) => ({ bytes: svg, contentType: "image/svg+xml", url });

test("identical asset imports retain catalog revision and files, while metadata updates publish once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-reuse-"));
  try {
    const store = new AssetStore(join(directory, "library"), download);
    const first = await store.import(input);
    const record = join(store.root, `${first.id}.json`);
    const originalBytes = await readFile(first.path);
    const revision = await store.fingerprint();
    const [imageInfo, recordInfo] = await Promise.all([lstat(first.path, { bigint: true }), lstat(record, { bigint: true })]);
    expect(await store.import(input)).toEqual(first);
    expect(await store.fingerprint()).toBe(revision);
    expect((await lstat(first.path, { bigint: true })).ino).toBe(imageInfo.ino);
    expect((await lstat(record, { bigint: true })).ino).toBe(recordInfo.ino);

    const changed = await store.import({ ...input, title: "Updated verified title" });
    expect(changed.id).toBe(first.id);
    expect(changed.createdAt).toBe(first.createdAt);
    expect((await store.read(first.id)).title).toBe("Updated verified title");
    const updatedRevision = await store.fingerprint();
    expect(updatedRevision).not.toBe(revision);
    expect((await lstat(first.path, { bigint: true })).ino).toBe(imageInfo.ino);
    await store.import({ ...input, title: "Updated verified title" });
    expect(await store.fingerprint()).toBe(updatedRevision);

    await writeFile(first.path, "corrupt image");
    await store.import({ ...input, title: "Updated verified title" });
    expect(await readFile(first.path)).toEqual(originalBytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("cancellation during a catalog read prevents import publication", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-cancel-"));
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  try {
    const store = new class extends AssetStore {
      beforeRead?: () => Promise<void>;
      override async read(id: string) {
        await this.beforeRead?.();
        return super.read(id);
      }
    }(join(directory, "library"), download);
    const first = await store.import(input);
    const revision = await store.fingerprint();
    const record = join(store.root, `${first.id}.json`), original = await readFile(record), originalBytes = await readFile(first.path);
    store.beforeRead = async () => { entered.resolve(); await resume.promise; };
    const controller = new AbortController();
    const pending = store.import({ ...input, title: "Cancelled replacement" }, controller.signal);
    await entered.promise;
    controller.abort(new Error("Import cancelled during catalog read."));
    resume.resolve();
    await expect(pending).rejects.toThrow("Import cancelled during catalog read.");
    expect(await readFile(record)).toEqual(original);
    expect(await store.fingerprint()).toBe(revision);
    expect(await readFile(first.path)).toEqual(originalBytes);
  } finally { resume.resolve(); await rm(directory, { recursive: true, force: true }); }
});

test("a cancelled download keeps its cancellation reason before image decoding", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-download-cancel-"));
  try {
    const controller = new AbortController();
    const store = new AssetStore(join(directory, "library"), async url => {
      controller.abort(new Error("Import cancelled during download."));
      return { bytes: Buffer.from("invalid image"), contentType: "image/png", url };
    });
    await expect(store.import(input, controller.signal)).rejects.toThrow("Import cancelled during download.");
    await expect(lstat(store.root)).rejects.toHaveProperty("code", "ENOENT");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
