import { expect, test } from "bun:test";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { z } from "zod";
import { AssetStore, assetImportSchema, fetchPublicBytes, isPrivateAddress, normalizeAsset, safeSvg } from "../engine/assets.ts";
import { assetSearchSchema, cancelAssetSearch, searchAssets, searchCatalog } from "../engine/asset-search.ts";
import { EngineClient, projectRoot } from "../agent/client.ts";

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="0 0 80 40"><path fill="currentColor" d="M10 10h60v20H10z"/></svg>');
const source = {
  title: "Fixture logo", entity: "Fixture project", assetUrl: "https://fixture.example/logo.svg", sourcePageUrl: "https://fixture.example/brand", sourceKind: "official" as const,
  rationale: "The source page identifies this exact project mark.", license: "Fixture permission", licenseUrl: "https://fixture.example/license", kind: "logo" as const,
};

test("asset normalization checks real bytes, preserves vector paths, and rejects active resources", async () => {
  const normalized = await normalizeAsset(svg, "logo", "#3b82f6");
  expect(normalized.mimeType).toBe("image/svg+xml");
  expect(normalized.bytes.toString()).toContain("<path");
  const image = await loadImage(Buffer.from(normalized.previewDataURL.split(",")[1]!, "base64"));
  expect([image.width, image.height]).toEqual([80, 40]);
  const canvas = createCanvas(image.width, image.height); const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
  expect([...context.getImageData(30, 20, 1, 1).data]).toEqual([59, 130, 246, 255]);
  expect(normalized.hasAlpha).toBe(true);
  const rectangular = await normalizeAsset(await canvas.encode("png"), "image");
  const trimmed = await normalizeAsset(await canvas.encode("png"), "logo");
  expect([rectangular.width, rectangular.height]).toEqual([80, 40]);
  expect([trimmed.width, trimmed.height]).toEqual([60, 20]);
  for (const body of ['<script>alert(1)</script>', '<image href="https://example.com/pixel.png"/>', '<path onclick="alert(1)"/>', '<style>@import "https://example.com/style";</style>', '<path fill="url(https://example.com/a)"/>', '<image href="&#104;ttps://example.com/a"/>']) {
    expect(() => safeSvg(Buffer.from(`<svg width="20" height="20">${body}</svg>`))).toThrow();
  }
  expect(() => safeSvg(Buffer.from('<svg width="999999" height="999999"/>'))).toThrow("dimensions");
  await expect(normalizeAsset(Buffer.from("this is a webpage, not an image"), "image")).rejects.toThrow("valid PNG");
  await expect(fetchPublicBytes("http://127.0.0.1:80/private" )).rejects.toThrow("Private");
  for (const address of ["127.0.0.1", "169.254.169.254", "10.1.2.3", "192.168.1.1", "::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) expect(isPrivateAddress(address)).toBe(true);
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPrivateAddress(address)).toBe(false);
});

test("reusable assets survive concurrent imports with provenance and caller-supplied local files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-assets-"));
  try {
    const store = new AssetStore(join(directory, "library"), async url => ({ bytes: svg, contentType: "image/svg+xml", url }));
    const first = await store.import(assetImportSchema.parse({ ...source, svgColor: "#111315" }));
    const second = await store.import(assetImportSchema.parse({ ...source, title: "Another verified entity", entity: "Another project" }));
    expect(second.id).not.toBe(first.id);
    await Promise.all(Array.from({ length: 5 }, () => store.import(assetImportSchema.parse(source))));
    expect((await store.list()).length).toBe(3);
    const restored = await store.read(first.id);
    expect(restored.entity).toBe(source.entity);
    expect(restored.sourceUrl).toBe(source.assetUrl);
    expect(restored.sourcePageUrl).toBe(source.sourcePageUrl);
    expect(restored.license).toBe(source.license);
    const repeated = await store.import(assetImportSchema.parse({ ...source, svgColor: "#111315", license: undefined, licenseUrl: undefined }));
    expect(repeated.id).toBe(first.id); expect(repeated.license).toBe(source.license); expect(repeated.licenseUrl).toBe(source.licenseUrl);
    const changedLicense = await store.import(assetImportSchema.parse({ ...source, svgColor: "#111315", license: "New explicit license", licenseUrl: undefined }));
    expect(changedLicense.license).toBe("New explicit license"); expect(changedLicense.licenseUrl).toBeUndefined();
    const separateIdentity = await store.import(assetImportSchema.parse({ ...source, entity: "Distinct entity", license: undefined, licenseUrl: undefined }));
    expect(separateIdentity.id).not.toBe(first.id); expect(separateIdentity.license).toBeUndefined();
    const sharedIdentity = { ...source, entity: "Concurrent provenance" };
    const [known] = await Promise.all([store.import(assetImportSchema.parse(sharedIdentity)), store.import(assetImportSchema.parse({ ...sharedIdentity, license: undefined, licenseUrl: undefined }))]);
    expect((await store.read(known.id)).license).toBe(source.license);
    expect((await lstat(restored.path)).mode & 0o777).toBe(0o600);
    expect((await lstat(store.root)).mode & 0o777).toBe(0o700);
    const local = join(directory, "generated.svg"); await writeFile(local, svg);
    const uploaded = await store.import(assetImportSchema.parse({ path: local, title: "Generated by my agent" }));
    expect(uploaded.entity).toBe("Generated by my agent");
    expect(uploaded.sourceUrl).toBeNull();
    expect(uploaded.sourcePageUrl).toBeNull();
    expect(uploaded.sourcePath).toBe(local);
    await expect(store.read("../unrelated")).rejects.toThrow("Invalid asset id");
    await expect(store.import(assetImportSchema.parse({ ...source, path: local }))).rejects.toThrow("exactly one");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("search resolves context, reports unavailable previews, and cancels research independently", async () => {
  expect(searchCatalog({ query: "Hermes", context: "" })).toEqual([]);
  expect(searchCatalog({ query: "Hermes", context: "Fashion and luxury clothing" })).toEqual([]);
  const agent = searchCatalog({ query: "Hermes", context: "The autonomous coding agent from Nous Research" });
  expect(agent.length).toBeGreaterThan(0);
  expect(agent.every(candidate => candidate.entity === "Hermes Agent")).toBe(true);
  const cli = searchCatalog({ query: "Gemini", context: "The terminal CLI coding assistant" });
  expect(cli.length).toBeGreaterThan(0);
  expect(cli.every(candidate => candidate.entity === "Gemini CLI")).toBe(true);
  expect(searchCatalog({ query: "Gemini", context: "Cryptocurrency exchange founded by the Winklevoss twins" })).toEqual([]);
  expect(searchCatalog({ query: "Claude", context: "Claude Monet the impressionist painter" })).toEqual([]);
  const crypto = await searchAssets(assetSearchSchema.parse({ query: "Gemini", context: "Cryptocurrency exchange founded by the Winklevoss twins" }), { download: async url => ({
    bytes: url.startsWith("https://api.svgl.app") ? Buffer.from(JSON.stringify([
      { title: "Gemini", category: "AI", url: "https://gemini.google.com", route: "https://fixture.example/google-gemini.svg" },
      { title: "Gemini", category: "Cryptocurrency", url: "https://gemini.com", route: "https://fixture.example/gemini-exchange.svg" },
      { title: "Unrelated Crypto Exchange", category: "Cryptocurrency", url: "https://fixture.example/winklevoss", route: "https://fixture.example/unrelated.svg" },
    ])) : svg, contentType: "image/svg+xml", url,
  }) });
  expect(crypto.candidates.map(candidate => candidate.sourcePageUrl)).toEqual(["https://gemini.com"]);
  const ambiguous = await searchAssets(assetSearchSchema.parse({ query: "Hermes" }), { download: async () => { throw new Error("An unresolved name must not search a less specific index."); } });
  expect(ambiguous.candidates).toHaveLength(0);
  expect(ambiguous.warnings[0]).toContain("identity");
  const found = await searchAssets(assetSearchSchema.parse({ query: "OpenAI" }), { download: async url => ({ bytes: svg, contentType: "image/svg+xml", url }) });
  expect(found.candidates.length).toBeGreaterThan(0);
  expect(found.candidates[0]?.previewDataURL).toStartWith("data:image/png;base64,");
  const unavailable = await searchAssets(assetSearchSchema.parse({ query: "OpenAI" }), { download: async () => { throw new Error("network unavailable"); } });
  expect(unavailable.candidates.length).toBeGreaterThan(0);
  expect(unavailable.warnings[0]).toContain("Preview unavailable");
  const research = searchAssets(assetSearchSchema.parse({ query: "A specific photograph", kind: "image", research: true, jobId: "cancel-me" }), { research: async (_input, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })) });
  expect(cancelAssetSearch("cancel-me").cancelled).toBe(true);
  await expect(research).rejects.toThrow("cancelled");
  expect(cancelAssetSearch("cancel-me").cancelled).toBe(false);
  const disconnected = new AbortController();
  const pending = searchAssets(assetSearchSchema.parse({ query: "A specific photograph", kind: "image", research: true, jobId: "disconnect-me" }), { research: async (_input, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })) }, disconnected.signal);
  disconnected.abort(new Error("Client disconnected"));
  await expect(pending).rejects.toThrow("Client disconnected");
  expect(cancelAssetSearch("disconnect-me").cancelled).toBe(false);
});

test("real CLI imports and places a local asset through the live engine with one undo step", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-engine-"));
  const socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw"), local = join(directory, "agent-result.svg");
  await writeFile(local, svg);
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const server = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { env: environment, stdout: "ignore", stderr: "pipe" });
  let client: EngineClient | undefined;
  try {
    for (let i = 0; i < 100 && !client; i++) {
      client = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (!client) await Bun.sleep(25);
    }
    if (!client) throw new Error("Asset test engine did not start.");
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "--json", "asset_import", JSON.stringify({ title: "Agent result", path: "agent-result.svg", x: 20, y: 40, width: 160 })], { cwd: directory, env: environment, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(stderr);
    const result = z.object({ asset: z.object({ id: z.string(), path: z.string() }), ids: z.array(z.string()) }).parse(JSON.parse(stdout));
    expect(result.ids).toHaveLength(1);
    expect(result.asset.path.startsWith(join(environment.XDG_DATA_HOME, "cutboard-native/assets"))).toBe(true);
    const scene = z.object({ elements: z.array(z.object({ type: z.string(), x: z.number(), width: z.number(), customData: z.object({ asset: z.object({ id: z.string() }) }) })) }).parse(await client.call("get_scene"));
    expect(scene.elements[0]?.type).toBe("image"); expect(scene.elements[0]?.x).toBe(20); expect(scene.elements[0]?.width).toBe(160);
    expect(scene.elements[0]?.customData.asset.id).toBe(result.asset.id);
    expect(scene.elements[0]?.customData.asset).not.toHaveProperty("path");
    expect(scene.elements[0]?.customData.asset).not.toHaveProperty("previewDataURL");
    await client.call("undo");
    expect(z.object({ elements: z.array(z.unknown()) }).parse(await client.call("get_scene")).elements).toHaveLength(0);
    const listed = z.object({ assets: z.array(z.object({ id: z.string() })) }).parse(await client.call("asset_list"));
    expect(listed.assets.map(asset => asset.id)).toContain(result.asset.id);
    await client.call("asset_place", { id: result.asset.id, x: 300, y: 200 });
    expect(z.object({ elements: z.array(z.unknown()) }).parse(await client.call("get_scene")).elements).toHaveLength(1);
    expect((await readFile(result.asset.path, "utf8"))).toContain("<path");
  } finally { client?.close(); server.kill(); await server.exited; await rm(directory, { recursive: true, force: true }); }
}, 30_000);

test("a different document daemon observes asset catalog changes through an empty scene patch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-observer-"));
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const engines = ["first", "second"].map(name => {
    const socket = join(directory, `${name}.sock`), file = join(directory, `${name}.excalidraw`);
    return { socket, file, process: Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { env: environment, stdout: "ignore", stderr: "pipe" }) };
  });
  const clients: EngineClient[] = [];
  let subscription: ReturnType<typeof createConnection> | undefined;
  try {
    for (const engine of engines) {
      let client: EngineClient | undefined;
      for (let attempt = 0; attempt < 100 && !client; attempt++) {
        client = await EngineClient.connect({ socket: engine.socket, file: engine.file, start: false }).catch(() => undefined);
        if (!client) await Bun.sleep(25);
      }
      if (!client) throw new Error("Catalog observer engine did not start.");
      clients.push(client);
    }
    subscription = createConnection(engines[1]!.socket);
    const lines = createInterface({ input: subscription })[Symbol.asyncIterator]();
    const next = () => new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No catalog subscription update arrived.")), 5000);
      void lines.next().then(line => {
        if (line.done) throw new Error("Catalog subscription closed.");
        resolve(JSON.parse(line.value));
      }).catch(reject).finally(() => clearTimeout(timer));
    });
    await once(subscription, "connect");
    subscription.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    const stateSchema = z.object({ revision: z.number(), ui: z.object({ assetCatalogRevision: z.string().min(1) }), dirty: z.boolean(), canUndo: z.boolean() });
    const initial = z.object({ result: stateSchema }).parse(await next()).result;
    expect(initial.dirty).toBe(false); expect(initial.canUndo).toBe(false);
    const local = join(directory, "shared.svg"); await writeFile(local, svg);
    const imported = z.object({ asset: z.object({ id: z.string() }) }).parse(await clients[0]!.call("asset_import", { path: local, title: "Shared across documents" }));
    const changed = z.object({ event: z.literal("patch"), patch: stateSchema.extend({
      baseRevision: z.number(), document: z.object({ elements: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }), files: z.object({ upsert: z.record(z.string(), z.unknown()), removed: z.array(z.string()) }) }),
      layers: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }),
    }) }).parse(await next()).patch;
    expect(changed.baseRevision).toBe(initial.revision);
    expect(changed.ui.assetCatalogRevision).not.toBe(initial.ui.assetCatalogRevision);
    expect(changed.document.elements).toEqual({ upsert: [], removed: [] });
    expect(changed.document.files).toEqual({ upsert: {}, removed: [] });
    expect(changed.layers).toEqual({ upsert: [], removed: [] });
    expect(changed.dirty).toBe(false); expect(changed.canUndo).toBe(false);
    const catalog = z.object({ catalogRevision: z.string(), assets: z.array(z.object({ id: z.string() })) }).parse(await clients[1]!.call("asset_list"));
    expect(catalog.catalogRevision).toBe(changed.ui.assetCatalogRevision);
    expect(catalog.assets.map(asset => asset.id)).toContain(imported.asset.id);
    expect(z.object({ elements: z.array(z.unknown()) }).parse(await clients[1]!.call("get_scene")).elements).toEqual([]);
  } finally {
    subscription?.destroy(); clients.forEach(client => client.close());
    engines.forEach(engine => engine.process.kill());
    await Promise.all(engines.map(engine => engine.process.exited));
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
