import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { DOMParser } from "linkedom";
import { z } from "zod";
import { watchCatalog } from "./catalog";
import { withFileLock } from "./storage";

const MAX_BYTES = 20 * 1024 * 1024;
const httpUrl = z.url().refine(value => ["http:", "https:"].includes(new URL(value).protocol), "Expected an HTTP or HTTPS URL");
const provenance = {
  title: z.string().trim().min(1).max(160),
  entity: z.string().trim().min(1).max(160),
  sourcePageUrl: httpUrl,
  sourceKind: z.enum(["official", "repository", "reference", "other"]),
  rationale: z.string().trim().min(1).max(1000),
  license: z.string().max(1000).optional(),
  licenseUrl: httpUrl.optional(),
};
export const assetCandidateSchema = z.object({
  ...provenance, assetUrl: httpUrl,
  svgColor: z.string().regex(/^#[a-f\d]{6}$/i).optional(),
  previewDataURL: z.string().startsWith("data:image/").optional(),
});
export const assetImportSchema = z.object({
  ...provenance,
  entity: provenance.entity.optional(), sourcePageUrl: httpUrl.optional(),
  sourceKind: provenance.sourceKind.default("other"), rationale: provenance.rationale.optional(),
  assetUrl: httpUrl.optional(), path: z.string().min(1).optional(),
  kind: z.enum(["logo", "image"]).default("image"), query: z.string().max(1500).default(""),
  svgColor: z.string().regex(/^#[a-f\d]{6}$/i).optional(),
  x: z.number().finite().default(0), y: z.number().finite().default(0), width: z.number().positive().finite().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
});
export const storedAssetSchema = z.object({
  ...provenance, id: z.string().regex(/^[a-f\d]{32}$/),
  sourcePageUrl: httpUrl.nullable(),
  kind: z.enum(["logo", "image"]), query: z.string(),
  sourceUrl: httpUrl.nullable(), sourcePath: z.string().optional(),
  mimeType: z.enum(["image/png", "image/svg+xml"]), width: z.number().positive(), height: z.number().positive(), hasAlpha: z.boolean(),
  createdAt: z.iso.datetime(), previewDataURL: z.string().startsWith("data:image/png;base64,"),
});
export type AssetCandidate = z.infer<typeof assetCandidateSchema>;
export type AssetImport = z.infer<typeof assetImportSchema>;
export type StoredAsset = z.infer<typeof storedAssetSchema> & { path: string };

export function isPrivateAddress(address: string): boolean {
  const value = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([a-f\d]{1,4}):([a-f\d]{1,4}))$/.exec(value);
  if (mapped?.[1]) return isPrivateAddress(mapped[1]);
  if (mapped?.[2] && mapped[3]) {
    const high = parseInt(mapped[2], 16), low = parseInt(mapped[3], 16);
    return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  if (value.includes(":")) return value === "::" || value === "::1" || /^(?:f[cd]|fe[89a-f]|ff)/.test(value);
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0));
}

/** Resolve and pin every redirect so DNS rebinding cannot reach local services. */
export async function fetchPublicBytes(rawUrl: string, options: { maxBytes?: number; accept?: string; signal?: AbortSignal } = {}) {
  const maximum = options.maxBytes ?? MAX_BYTES;
  let url = new URL(httpUrl.parse(rawUrl));
  for (let redirect = 0; redirect <= 5; redirect++) {
    if (url.username || url.password || url.hostname === "localhost" || url.port && !["80", "443"].includes(url.port)) throw new Error("Asset URLs must use public HTTP or HTTPS services.");
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    if (isPrivateAddress(hostname)) throw new Error("Private asset URLs are not allowed.");
    const addresses = await lookup(hostname, { all: true });
    if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) throw new Error("Private asset URLs are not allowed.");
    const address = addresses[0]!;
    const response = await new Promise<import("node:http").IncomingMessage>((accept, reject) => {
      const request = (url.protocol === "https:" ? requestHttps : requestHttp)(url, {
        headers: { "User-Agent": "Cutboard-Native/0.1", Accept: options.accept ?? "image/*" },
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
        lookup: (_host, settings, callback) => callback(null, settings.all ? [address] : address.address, settings.all ? undefined : address.family),
      }, accept);
      request.on("error", reject); request.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
      response.destroy();
      if (!response.headers.location || redirect === 5) throw new Error("Asset URL redirected too many times.");
      url = new URL(httpUrl.parse(new URL(response.headers.location, url).toString()));
      continue;
    }
    try {
      if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) throw new Error(`Asset source returned HTTP ${response.statusCode ?? "unknown"}.`);
      if (Number(response.headers["content-length"]) > maximum) throw new Error(`Asset response exceeds ${maximum} bytes.`);
      const chunks: Buffer[] = []; let length = 0;
      for await (const chunk of response) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += bytes.length;
        if (length > maximum) throw new Error(`Asset response exceeds ${maximum} bytes.`);
        chunks.push(bytes);
      }
      return { bytes: Buffer.concat(chunks, length), contentType: response.headers["content-type"] ?? "", url: url.toString() };
    } finally { response.destroy(); }
  }
  throw new Error("Asset URL redirected too many times.");
}

function dimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width > 16_384 || height > 16_384 || width * height > 50_000_000) throw new Error("Asset dimensions must fit within 16384 pixels per side and 50 million pixels.");
  return { width, height };
}

/** Preserve vector paths while rejecting active content and remote dependencies. */
export function parseSafeSvg(bytes: Uint8Array) {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/<!doctype|<!entity|<\?xml-stylesheet/i.test(source)) throw new Error("SVG contains active or external content.");
  const document = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = document.documentElement;
  if (root.localName !== "svg" || document.querySelector("parsererror")) throw new Error("Asset is not a valid SVG.");
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (["script", "foreignobject", "iframe", "object", "embed", "audio", "video", "animate", "animatemotion", "animatetransform", "set", "discard"].includes(element.localName.toLowerCase())) throw new Error("SVG contains active content.");
    for (const attribute of element.attributes) {
      const name = attribute.name.toLowerCase(), value = attribute.value.trim();
      if (name.startsWith("on") || /(?:javascript|vbscript)\s*:/i.test(value)) throw new Error("SVG contains active content.");
      if (value.includes("\\")) throw new Error("SVG contains unsupported escaped resource syntax.");
      if (["href", "xlink:href", "src"].includes(name) && !value.startsWith("#")) throw new Error("SVG contains an external resource.");
    }
    const css = `${element.getAttribute("style") ?? ""} ${element.localName === "style" ? element.textContent : ""}`;
    if (/@import|expression\s*\(|\\/i.test(css)) throw new Error("SVG contains unsupported or external CSS.");
    for (const match of css.matchAll(/url\(\s*["']?([^)'"\s]+)/gi)) if (!match[1]?.startsWith("#")) throw new Error("SVG contains an external resource.");
    for (const attribute of element.attributes) for (const match of attribute.value.matchAll(/url\(\s*["']?([^)'"\s]+)/gi)) if (!match[1]?.startsWith("#")) throw new Error("SVG contains an external resource.");
  }
  return root;
}

export function safeSvg(bytes: Uint8Array, color?: string) {
  const root = parseSafeSvg(bytes);
  const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const number = (value: string | null) => value && /^\d*\.?\d+(?:px)?$/.test(value.trim()) ? parseFloat(value) : undefined;
  const width = number(root.getAttribute("width")) ?? viewBox?.[2];
  const height = number(root.getAttribute("height")) ?? viewBox?.[3];
  const original = dimensions(width ?? 0, height ?? 0);
  if (!viewBox) root.setAttribute("viewBox", `0 0 ${original.width} ${original.height}`);
  const scale = Math.min(1, 2560 / Math.max(original.width, original.height));
  root.setAttribute("width", String(Math.max(1, Math.round(original.width * scale))));
  root.setAttribute("height", String(Math.max(1, Math.round(original.height * scale))));
  if (color) root.setAttribute("color", color);
  return Buffer.from(root.toString());
}

function rasterDimensions(bytes: Buffer) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return dimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const type = bytes.toString("ascii", 12, 16);
    if (type === "VP8X") return dimensions(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3));
    if (type === "VP8L") return dimensions(1 + (bytes.readUInt32LE(21) & 0x3fff), 1 + (bytes.readUInt32LE(21) >> 14 & 0x3fff));
    if (type === "VP8 ") return dimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    for (let offset = 2; offset + 4 < bytes.length;) {
      if (bytes[offset] !== 0xff) break;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd7) continue;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) return dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      offset += length;
    }
  }
  throw new Error("Expected a valid PNG, JPEG, WebP, GIF, or SVG image.");
}

export async function normalizeAsset(input: Buffer, kind: "logo" | "image", svgColor?: string) {
  if (!input.length || input.length > MAX_BYTES) throw new Error("Asset must contain between 1 byte and 20 MiB.");
  const vector = /<svg\b/i.test(input.toString("utf8", 0, Math.min(input.length, 4096)));
  const source = vector ? safeSvg(input, svgColor) : input;
  if (!vector) rasterDimensions(source);
  const image = await loadImage(source).catch(error => { throw new Error(`Asset could not be decoded: ${error instanceof Error ? error.message : String(error)}`); });
  dimensions(image.width, image.height);
  const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const context = canvas.getContext("2d"); context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let hasAlpha = false, left = canvas.width, top = canvas.height, right = 0, bottom = 0;
  for (let offset = 3; offset < pixels.length; offset += 4) {
    const alpha = pixels[offset]!;
    if (alpha < 255) hasAlpha = true;
    if (alpha === 0) continue;
    const index = (offset - 3) / 4, x = index % canvas.width, y = Math.floor(index / canvas.width);
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  if (left >= right || top >= bottom) throw new Error("Asset contains no visible pixels.");
  const trim = !vector && kind === "logo" && hasAlpha;
  const width = trim ? right - left : canvas.width, height = trim ? bottom - top : canvas.height;
  const normalized = trim ? createCanvas(width, height) : canvas;
  if (trim) normalized.getContext("2d").drawImage(canvas, left, top, width, height, 0, 0, width, height);
  const previewScale = Math.min(1, 160 / Math.max(width, height));
  const preview = createCanvas(Math.max(1, Math.round(width * previewScale)), Math.max(1, Math.round(height * previewScale)));
  preview.getContext("2d").drawImage(normalized, 0, 0, preview.width, preview.height);
  const bytes = vector ? source : await normalized.encode("png");
  if (bytes.length > MAX_BYTES) throw new Error("Normalized asset exceeds 20 MiB. Choose a smaller image.");
  return { bytes, mimeType: vector ? "image/svg+xml" as const : "image/png" as const, width, height, hasAlpha, previewDataURL: `data:image/png;base64,${(await preview.encode("png")).toString("base64")}` };
}

export class AssetStore {
  constructor(readonly root = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "cutboard-native/assets"), private readonly download = fetchPublicBytes) {}
  private async directory() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error(`Asset directory must be owned by this user with mode 0700: ${this.root}`);
  }
  async import(input: AssetImport, signal?: AbortSignal): Promise<StoredAsset> {
    signal?.throwIfAborted();
    if (Boolean(input.path) === Boolean(input.assetUrl)) throw new Error("Provide exactly one assetUrl or local path.");
    if (input.assetUrl && (!input.entity || !input.sourcePageUrl || !input.rationale)) throw new Error("Remote assets require their canonical entity, sourcePageUrl, and identity rationale.");
    if (input.path) {
      const file = await stat(resolve(input.path));
      if (!file.isFile() || file.size > MAX_BYTES) throw new Error("Local asset must be an image file of at most 20 MiB.");
    }
    const downloaded = input.assetUrl ? await this.download(input.assetUrl, { signal }) : { bytes: await readFile(resolve(input.path!)), url: null };
    signal?.throwIfAborted();
    const normalized = await normalizeAsset(downloaded.bytes, input.kind, input.svgColor);
    signal?.throwIfAborted();
    const metadata = { ...input, entity: input.entity ?? input.title, sourcePageUrl: input.sourcePageUrl ?? null, rationale: input.rationale ?? "Local image supplied by the user or their agent.", sourceUrl: downloaded.url, ...(input.path ? { sourcePath: resolve(input.path) } : {}) };
    const id = createHash("sha256").update(normalized.bytes).update(JSON.stringify([metadata.entity, metadata.sourcePageUrl, downloaded.url])).digest("hex").slice(0, 32);
    const incoming = storedAssetSchema.parse({ ...metadata, ...normalized, id, createdAt: new Date().toISOString() });
    await this.directory();
    const record = join(this.root, `${id}.json`);
    return withFileLock(record, async () => {
      signal?.throwIfAborted();
      const existing = await this.read(id).catch(async error => {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
        // A missing image can be repaired without replacing its existing provenance.
        const metadata = await this.metadata(id).catch(error => {
          if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
          throw error;
        });
        return metadata ? { ...metadata, path: this.path(metadata) } : null;
      });
      const conflictingLicense = existing && (incoming.license !== undefined && existing.license !== undefined && incoming.license !== existing.license
        || incoming.licenseUrl !== undefined && existing.licenseUrl !== undefined && incoming.licenseUrl !== existing.licenseUrl);
      const asset = storedAssetSchema.parse({
        ...incoming, createdAt: existing?.createdAt ?? incoming.createdAt,
        license: incoming.license ?? (conflictingLicense ? undefined : existing?.license),
        licenseUrl: incoming.licenseUrl ?? (conflictingLicense ? undefined : existing?.licenseUrl),
      });
      const path = this.path(asset);
      const cachedFile = existing ? await lstat(path).catch(error => {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
        throw error;
      }) : null;
      if (cachedFile && (!cachedFile.isFile() || cachedFile.isSymbolicLink() || cachedFile.size > MAX_BYTES)) throw new Error("Asset file is not a valid local image.");
      const sameBytes = cachedFile && normalized.bytes.equals(await readFile(path));
      const serialized = JSON.stringify(asset);
      // Once publication starts, finish both files even if the caller disconnects.
      signal?.throwIfAborted();
      if (!sameBytes) await this.write(path, normalized.bytes);
      if (existing) {
        const { path: _path, ...metadata } = existing;
        if (serialized === JSON.stringify(metadata)) return { ...asset, path };
      }
      await this.write(record, Buffer.from(serialized));
      return { ...asset, path };
    });
  }
  async list(): Promise<StoredAsset[]> {
    await this.directory();
    const assets = await Promise.all((await readdir(this.root)).filter(name => /^[a-f\d]{32}\.json$/.test(name)).map(name => this.read(name.slice(0, 32))));
    return assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async fingerprint(): Promise<string> {
    await this.directory();
    const names = (await readdir(this.root)).filter(name => /^[a-f\d]{32}\.json$/.test(name)).sort();
    const records = await Promise.all(names.map(async name => {
      const info = await lstat(join(this.root, name), { bigint: true }).catch(error => {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
        throw error;
      });
      return info ? `${name}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : "";
    }));
    return createHash("sha256").update(records.join("\n")).digest("hex");
  }
  async catalog() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const catalogRevision = await this.fingerprint();
      const assets = await this.list();
      if (catalogRevision === await this.fingerprint()) return { assets, catalogRevision };
    }
    throw new Error("Asset library changed while listing it. Try again.");
  }
  async watch(onChange: (revision: string) => void, onError: (error: Error) => void) {
    await this.directory();
    return watchCatalog({ directory: this.root, accepts: filename => /^[a-f\d]{32}\.json$/.test(filename), fingerprint: () => this.fingerprint(), onChange, onError });
  }
  async read(id: string): Promise<StoredAsset> {
    const asset = await this.metadata(id);
    const path = this.path(asset); const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES) throw new Error("Asset file is not a valid local image.");
    return { ...asset, path };
  }
  private async metadata(id: string) {
    if (!/^[a-f\d]{32}$/.test(id)) throw new Error("Invalid asset id.");
    const asset = storedAssetSchema.parse(JSON.parse(await readFile(join(this.root, `${id}.json`), "utf8")));
    if (asset.id !== id) throw new Error("Asset record identity does not match its filename.");
    return asset;
  }
  private path(asset: z.infer<typeof storedAssetSchema>) { return join(this.root, `${asset.id}.${asset.mimeType === "image/svg+xml" ? "svg" : "png"}`); }
  private async write(path: string, bytes: Buffer) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 }); await rename(temporary, path); }
    finally { await rm(temporary, { force: true }); }
  }
}

export const sharedAssetStore = new AssetStore();

export async function prepareAssetCommand(method: string, params: unknown, signal?: AbortSignal): Promise<{ method: string; params: Record<string, unknown> } | { result: unknown } | null> {
  signal?.throwIfAborted();
  if (method === "asset_search") {
    const { searchAssets, assetSearchSchema } = await import("./asset-search.ts");
    return { result: await searchAssets(assetSearchSchema.parse(params ?? {}), {}, signal) };
  }
  if (method === "asset_list") return { result: await sharedAssetStore.catalog() };
  if (method === "asset_cancel") {
    const { cancelAssetSearch } = await import("./asset-search.ts");
    const input = z.object({ jobId: z.string().min(1).max(100) }).parse(params);
    return { result: cancelAssetSearch(input.jobId) };
  }
  if (method !== "asset_import") return null;
  const input = assetImportSchema.parse(params);
  const asset = await sharedAssetStore.import(input, signal);
  return { method: "asset_place", params: { id: asset.id, x: input.x, y: input.y, ...(input.width === undefined ? {} : { width: input.width }), ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision }) } };
}
