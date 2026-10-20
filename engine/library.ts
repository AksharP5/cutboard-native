import { createHash, randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { mergeLibraryItems, distributeLibraryItemsOnSquareGrid } from "@excalidraw/excalidraw/data/library";
import { parseDocument, serializeLibrary } from "./files";
import { duplicateElements, getNonDeletedElements, newElementWith, restoreLibraryItems } from "./upstream";
import type { BinaryFiles, ExcalidrawElement, FileId, LibraryItem } from "./upstream";
import { claimDocument } from "./ownership";
import { EngineError } from "./protocol";
import { watchCatalog } from "./catalog";

export type StoredLibraryItem = LibraryItem & { name: string; files: BinaryFiles };
type LibraryData = { items: StoredLibraryItem[]; migrations: string[] };
const envelope = z.object({
  type: z.literal("excalidrawlib"), version: z.union([z.literal(1), z.literal(2)]),
  libraryItems: z.array(z.unknown()).max(10_000).optional(), library: z.array(z.unknown()).max(10_000).optional(),
  files: z.record(z.string(), z.unknown()).optional(), cutboardMigrations: z.array(z.string()).default([]),
});
const entry = z.object({
  id: z.string().min(1).optional(), name: z.string().optional(), elements: z.array(z.unknown()),
  status: z.enum(["published", "unpublished"]).default("unpublished"), created: z.number().finite().optional(),
  files: z.record(z.string(), z.unknown()).optional(),
}).passthrough();
const maximumBytes = 128 * 1024 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const revisionFor = (info: BigIntStats) => hash(`${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`);
const missing = (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";

function parseLibrary(input: unknown): LibraryData {
  const data = envelope.parse(input);
  const source = data.version === 1 ? data.library : data.libraryItems;
  if (!source) throw new Error("Library has no items.");
  const items = source.flatMap(value => {
    const metadata = entry.parse(Array.isArray(value) ? { elements: value } : value);
    const document = parseDocument({ type: "excalidraw", elements: metadata.elements, files: { ...data.files, ...metadata.files } });
    const elements = getNonDeletedElements(document.elements);
    const restored = restoreLibraryItems([{ ...metadata, id: metadata.id ?? randomUUID(), created: metadata.created ?? Date.now(), elements }], "unpublished")[0];
    if (!restored) return [];
    const referenced = new Set(elements.flatMap(element => element.type === "image" && element.fileId ? [element.fileId] : []));
    const files = Object.fromEntries(Object.entries(document.files).filter(([id]) => referenced.has(id as FileId)));
    return [{ ...restored, name: metadata.name ?? "Untitled", files }];
  });
  return { items, migrations: data.cutboardMigrations };
}

function merge(current: StoredLibraryItem[], incoming: StoredLibraryItem[]) {
  const added: StoredLibraryItem[] = [];
  const resolved = new Map<string, string>();
  const fileVersions = new Map(current.map(item => [item.id, hash(JSON.stringify(item.files))]));
  const contents = (item: StoredLibraryItem) => hash(JSON.stringify(item.elements.map(element => {
    const { version, versionNonce, index, updated, ...content } = element;
    return content;
  })));
  const contentVersions = new Map(current.map(item => [item.id, contents(item)]));
  for (const item of incoming) {
    const files = hash(JSON.stringify(item.files)), content = contents(item);
    // Source restoration may reindex bound text and assign a fresh nonce.
    // Identical restored content must still deduplicate across repeated adds.
    const duplicate = [...current, ...added].find(existing => fileVersions.get(existing.id) === files && (mergeLibraryItems([existing], [item]).length === 1 || contentVersions.get(existing.id) === content));
    if (duplicate) { resolved.set(item.id, duplicate.id); continue; }
    const id = [...current, ...added].some(existing => existing.id === item.id) ? randomUUID() : item.id;
    const next = { ...item, id };
    resolved.set(item.id, id); added.push(next); fileVersions.set(id, files); contentVersions.set(id, content);
  }
  return { items: [...added, ...current], added: added.map(item => item.id), resolved };
}

async function atomicWrite(path: string, body: string) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(body); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } finally { await unlink(temporary).catch(error => { if (!missing(error)) throw error; }); }
}

/** One user library, shared across document processes. Kernel locks protect
 * read/merge/rename writes and release automatically after a crash. */
export class LibraryStore {
  readonly path: string;
  constructor(readonly root = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "cutboard-native/library")) {
    this.path = join(root, "library.excalidrawlib");
  }
  private async directory() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error(`Library directory must be owned by this user with mode 0700: ${this.root}`);
  }
  private async read() {
    await this.directory();
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => { if (missing(error)) return null; throw error; });
    if (!file) return { items: [], migrations: [], libraryRevision: hash("missing") } satisfies LibraryData & { libraryRevision: string };
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.size > BigInt(maximumBytes) || info.uid !== BigInt(process.getuid!()) || info.mode & 0o077n) throw new Error("Saved library must be a private file of at most 128 MiB.");
      return { ...parseLibrary(JSON.parse(await file.readFile("utf8"))), libraryRevision: revisionFor(info) };
    } finally { await file.close(); }
  }
  async get() {
    const { items, libraryRevision } = await this.read();
    return { items, libraryRevision };
  }
  async fingerprint() {
    await this.directory();
    const info = await lstat(this.path, { bigint: true }).catch(error => { if (missing(error)) return null; throw error; });
    return info ? revisionFor(info) : hash("missing");
  }
  private async mutate<T extends object>(change: (data: LibraryData) => { data: LibraryData; result: T }) {
    await this.directory();
    const deadline = Date.now() + 5000;
    let release: (() => Promise<void>) | undefined;
    while (!release) {
      try { release = await claimDocument(this.path); }
      catch (error) {
        if (!(error instanceof EngineError) || error.code !== "DOCUMENT_BUSY" || Date.now() >= deadline) throw error;
        await Bun.sleep(10);
      }
    }
    try {
      const current = await this.read();
      const { data, result } = change(current);
      if (JSON.stringify([data.items, data.migrations]) === JSON.stringify([current.items, current.migrations])) return { ...result, libraryRevision: current.libraryRevision };
      const serialized: unknown = JSON.parse(serializeLibrary(data.items));
      const body = JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(serialized), ...(data.migrations.length ? { cutboardMigrations: data.migrations } : {}) }, null, 2);
      if (Buffer.byteLength(body) > maximumBytes) throw new Error("Saved library exceeds 128 MiB.");
      await atomicWrite(this.path, body);
      return { ...result, libraryRevision: await this.fingerprint() };
    } finally { await release(); }
  }
  async add(input: { elements: readonly ExcalidrawElement[]; files: BinaryFiles; name?: string }) {
    const item = parseLibrary({ type: "excalidrawlib", version: 2, libraryItems: [{ id: randomUUID(), elements: input.elements, files: input.files, name: input.name }] }).items[0];
    if (!item) throw new EngineError("EMPTY_SELECTION", "Select elements to add to the library.");
    return this.mutate(current => {
      const merged = merge(current.items, [item]);
      return { data: { ...current, items: merged.items }, result: { id: merged.resolved.get(item.id)!, added: merged.added.length } };
    });
  }
  async remove(ids: readonly string[]) {
    return this.mutate(current => {
      for (const id of ids) if (!current.items.some(item => item.id === id)) throw new EngineError("NOT_FOUND", `Unknown library item: ${id}`);
      const selected = new Set(ids);
      return { data: { ...current, items: current.items.filter(item => !selected.has(item.id)) }, result: { removed: selected.size } };
    });
  }
  async import(path: string) {
    const incoming = await this.readImport(path);
    return this.mutate(current => {
      const merged = merge(current.items, incoming.items);
      return { data: { ...current, items: merged.items }, result: { count: incoming.items.length, added: merged.added.length } };
    });
  }
  private async readImport(path: string) {
    const file = Bun.file(path);
    if (file.size > maximumBytes) throw new Error("Library import exceeds 128 MiB.");
    return parseLibrary(await file.json());
  }
  async export(path: string) {
    const destination = resolve(path);
    if (destination === resolve(this.path)) throw new Error("Choose an export path outside the saved library storage.");
    const { items, libraryRevision } = await this.get();
    const release = await claimDocument(destination);
    try { await atomicWrite(destination, serializeLibrary(items)); } finally { await release(); }
    return { path: destination, count: items.length, libraryRevision };
  }
  async migrate(legacy: unknown, files: BinaryFiles) {
    if (!Array.isArray(legacy) || !legacy.length) return { added: 0, libraryRevision: await this.fingerprint() };
    const incoming = parseLibrary({ type: "excalidrawlib", version: 2, libraryItems: legacy, files });
    const referencedFiles = Object.assign({}, ...incoming.items.map(item => item.files));
    const receipt = hash(JSON.stringify([legacy, referencedFiles]));
    return this.mutate(current => {
      if (current.migrations.includes(receipt)) return { data: current, result: { added: 0 } };
      const merged = merge(current.items, incoming.items);
      return { data: { items: merged.items, migrations: [...current.migrations, receipt] }, result: { added: merged.added.length } };
    });
  }
  async selection(ids: readonly string[]) {
    if (!ids.length) throw new EngineError("EMPTY_SELECTION", "Choose library items to insert.");
    const { items } = await this.get();
    const selected = [...new Set(ids)].map(id => {
      const item = items.find(item => item.id === id);
      if (!item) throw new EngineError("NOT_FOUND", `Unknown library item: ${id}`);
      return item;
    });
    const files: BinaryFiles = {};
    const prepared = selected.map(item => {
      const mapping = new Map<FileId, FileId>();
      for (const [id, file] of Object.entries(item.files)) {
        const next = hash(`${file.mimeType}\0${file.dataURL}`) as FileId;
        files[next] = { ...file, id: next }; mapping.set(id as FileId, next);
      }
      const elements = duplicateElements({ type: "everything", elements: item.elements, randomizeSeed: true, preserveFrameChildrenOrder: true }).duplicatedElements.map(element => {
        if (element.type !== "image" || !element.fileId) return element;
        const fileId = mapping.get(element.fileId);
        if (!fileId) throw new Error(`Library image has no saved image bytes: ${element.id}`);
        return newElementWith(element, { fileId });
      });
      return { ...item, elements };
    });
    return { elements: distributeLibraryItemsOnSquareGrid(prepared), files };
  }
  async watch(onChange: (revision: string) => void, onError: (error: Error) => void) {
    await this.directory();
    return watchCatalog({ directory: this.root, accepts: filename => filename === "library.excalidrawlib", fingerprint: () => this.fingerprint(), onChange, onError });
  }
}

export const sharedLibraryStore = new LibraryStore();
