import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { assetSearchSchema, searchAssets } from "../engine/asset-search";
import { AssetStore, assetImportSchema } from "../engine/assets";

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><path d="M10 10h60v20H10z"/></svg>');
const input = assetImportSchema.parse({
  title: "Fixture logo", entity: "Fixture project", kind: "logo",
  assetUrl: "https://fixture.example/logo.svg", sourcePageUrl: "https://fixture.example/brand",
  sourceKind: "official", rationale: "The source page identifies this exact project mark.",
});

test("normalized bytes above the cache limit never publish an unreadable asset", async () => {
  const canvas = createCanvas(2560, 2560), context = canvas.getContext("2d");
  const pixels = context.createImageData(canvas.width, canvas.height);
  let seed = 0x174e27;
  for (let i = 0; i < pixels.data.length; i += 4) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    pixels.data[i] = seed & 255;
    pixels.data[i + 1] = seed >>> 8 & 255;
    pixels.data[i + 2] = seed >>> 16 & 255;
    pixels.data[i + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  const jpeg = Buffer.from(await canvas.encode("jpeg", 100));
  expect(jpeg.length).toBeLessThan(20 * 1024 * 1024);
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-size-"));
  try {
    const store = new AssetStore(join(directory, "catalog"), async url => ({ bytes: url.endsWith(".jpg") ? jpeg : svg, contentType: "image/*", url }));
    const original = await store.import(input);
    const revision = await store.fingerprint();
    await expect(store.import({ ...input, assetUrl: "https://fixture.example/noise.jpg", kind: "image" })).rejects.toThrow("Normalized asset exceeds 20 MiB");
    expect(await store.fingerprint()).toBe(revision);
    expect(await store.list()).toEqual([original]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 15_000);

test("repairing missing cached bytes retains the record's provenance and creation date", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-repair-"));
  try {
    const store = new AssetStore(join(directory, "catalog"), async url => ({ bytes: svg, contentType: "image/svg+xml", url }));
    const original = await store.import({ ...input, license: "Fixture permission", licenseUrl: "https://fixture.example/license" });
    const originalBytes = await readFile(original.path);
    const record = join(store.root, `${original.id}.json`), metadata = await readFile(record);
    const revision = await store.fingerprint();
    await rm(original.path);
    expect(await store.import(input)).toEqual(original);
    expect(await readFile(original.path)).toEqual(originalBytes);
    expect(await readFile(record)).toEqual(metadata);
    expect(await store.fingerprint()).toBe(revision);
    expect(await store.list()).toEqual([original]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("generic URL overlap cannot authorize an explicitly conflicting logo identity", async () => {
  const google = { title: "Gemini", category: "AI", url: "https://gemini.google.com", route: "https://fixture.example/google.svg" };
  const exchange = { title: "Gemini", category: "Cryptocurrency", url: "https://gemini.com", route: "https://fixture.example/exchange.svg" };
  for (const context of ["Cryptocurrency exchange at https://gemini.com", "Cryptocurrency exchange on google.com", "Cryptocurrency exchange and AI tools"]) {
    for (const candidates of [[google], [google, exchange]]) {
      const downloads: string[] = [];
      const found = await searchAssets(assetSearchSchema.parse({ query: "Gemini", context }), { download: async url => {
        downloads.push(url);
        return { bytes: url.startsWith("https://api.svgl.app") ? Buffer.from(JSON.stringify(candidates)) : svg, contentType: "image/*", url };
      } });
      expect(found.candidates.map(candidate => candidate.sourcePageUrl)).toEqual(candidates.length === 1 ? [] : ["https://gemini.com"]);
      expect(downloads).not.toContain(google.route);
      if (candidates.length === 1) expect(found.warnings.join(" ")).toContain("No unambiguous identity match");
      else expect(found.candidates[0]?.previewDataURL).toStartWith("data:image/png;base64,");
    }
  }
});
