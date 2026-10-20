import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client";
import { assetCandidateSchema, storedAssetSchema } from "../engine/assets";

const importedSchema = z.object({ asset: storedAssetSchema.extend({ path: z.string() }), ids: z.array(z.string()).length(1) });
const sceneSchema = z.object({ elements: z.array(z.object({ id: z.string(), type: z.string(), isDeleted: z.boolean() }).passthrough()), files: z.record(z.string(), z.unknown()) });

async function withAssetApp(run: (app: {
  directory: string;
  file: string;
  mcp: Client;
  cli: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  tool: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-asset-acceptance-")), socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  const env = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const server = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file, "--no-autosave"], { env, stdout: "ignore", stderr: "pipe" });
  const mcp = new Client({ name: "cutboard-asset-acceptance", version: "1.0.0" });
  let engine: EngineClient | undefined;
  try {
    for (let attempt = 0; attempt < 200 && !engine; attempt++) {
      engine = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (server.exitCode !== null) throw new Error(await new Response(server.stderr).text());
      if (!engine) await Bun.sleep(25);
    }
    if (!engine) throw new Error("Asset acceptance engine did not start.");
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "mcp"], cwd: directory, env, stderr: "pipe" }));
    const cli = async (method: string, params: Record<string, unknown> = {}) => {
      const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), "--socket", socket, "--file", file, "--no-start", "--json", method, JSON.stringify(params)], { cwd: directory, env, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (code !== 0) throw new Error(stderr);
      const result: unknown = JSON.parse(stdout); return result;
    };
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await mcp.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result.content));
      return result.structuredContent;
    };
    await run({ directory, file, mcp, cli, tool });
  } finally {
    await mcp.close(); engine?.close();
    if (server.exitCode === null) server.kill();
    await server.exited; await rm(directory, { recursive: true, force: true });
  }
}

test("CLI and MCP reuse a saved image, export real pixels and undo only the requested insertion", () => withAssetApp(async ({ directory, file, mcp, cli, tool }) => {
  const tools = (await mcp.listTools()).tools.map(tool => tool.name);
  expect(tools).toEqual(expect.arrayContaining(["asset_search", "asset_cancel", "asset_import", "asset_list", "asset_place"]));
  const search = z.object({ candidates: z.array(z.unknown()), warnings: z.array(z.string()) }).parse(await cli("asset_search", { query: "An image supplied by my external agent", kind: "image" }));
  expect(search.candidates).toEqual([]); expect(search.warnings.join(" ")).toContain("research");
  const canvas = createCanvas(80, 40), context = canvas.getContext("2d");
  context.fillStyle = "#24a148"; context.fillRect(20, 10, 40, 20);
  const local = join(directory, "agent result.png"); await writeFile(local, await canvas.encode("png"));
  const imported = importedSchema.parse(await tool("asset_import", { path: "agent result.png", title: "Agent image", kind: "image", x: 40, y: 70, width: 160 }));
  const catalog = z.object({ assets: z.array(storedAssetSchema) }).parse(await cli("asset_list"));
  expect(catalog.assets.map(asset => asset.id)).toEqual([imported.asset.id]);
  expect(await loadImage(Buffer.from(imported.asset.previewDataURL.split(",")[1]!, "base64"))).toMatchObject({ width: 80, height: 40 });
  await rm(local);
  await cli("create_elements", { elements: [{ id: "human-shape", type: "rectangle", x: 600, y: 0, width: 120, height: 80 }] });
  const placed = importedSchema.parse(await tool("asset_place", { id: imported.asset.id, x: 300, y: 200, width: 160 }));
  const png = await mcp.callTool({ name: "export_file", arguments: { format: "png", ids: placed.ids } });
  expect(png.isError).not.toBe(true);
  const image = z.object({ type: z.literal("image"), mimeType: z.literal("image/png"), data: z.string() }).parse(z.array(z.object({ type: z.string() }).passthrough()).parse(png.content).find(item => item.type === "image"));
  const decoded = await loadImage(Buffer.from(image.data, "base64")), pixels = createCanvas(decoded.width, decoded.height), painter = pixels.getContext("2d"); painter.drawImage(decoded, 0, 0);
  expect([...painter.getImageData(Math.floor(decoded.width / 2), Math.floor(decoded.height / 2), 1, 1).data]).toEqual([36, 161, 72, 255]);
  await cli("undo");
  expect(sceneSchema.parse(await tool("get_scene")).elements.map(element => element.id).sort()).toEqual([imported.ids[0]!, "human-shape"].sort());
  await cli("undo"); await tool("undo");
  expect(sceneSchema.parse(await cli("get_scene")).elements).toEqual([]);
  expect(z.object({ assets: z.array(storedAssetSchema) }).parse(await tool("asset_list")).assets.map(asset => asset.id)).toEqual([imported.asset.id]);
  await cli("asset_place", { id: imported.asset.id, x: 10, y: 20 }); await tool("save");
  const saved = sceneSchema.parse(JSON.parse(await readFile(file, "utf8")));
  const live = saved.elements.filter(element => !element.isDeleted);
  expect(live).toHaveLength(1); expect(Object.keys(saved.files)).toHaveLength(1);
  const provenance = z.object({ asset: storedAssetSchema.omit({ previewDataURL: true }).partial().passthrough() }).parse(live[0]!.customData).asset;
  expect(provenance.id).toBe(imported.asset.id); expect(provenance).not.toHaveProperty("sourcePath"); expect(provenance).not.toHaveProperty("path"); expect(provenance).not.toHaveProperty("previewDataURL");
}), 30_000);

test.skipIf(Bun.env.CUTBOARD_PUBLIC_ASSET_ACCEPTANCE !== "1")("public logo discovery through MCP imports the actual candidate and exports through CLI", () => withAssetApp(async ({ directory, cli, tool }) => {
  const result = z.object({ candidates: z.array(assetCandidateSchema), warnings: z.array(z.string()) }).parse(await tool("asset_search", { query: "OpenAI", context: "OpenAI ChatGPT company", kind: "logo" }));
  const candidate = result.candidates.find(candidate => candidate.previewDataURL);
  if (!candidate) throw new Error(`No verified downloadable logo preview: ${result.warnings.join(" ")}`);
  expect(candidate.entity.toLowerCase()).toContain("openai");
  const imported = importedSchema.parse(await cli("asset_import", { ...candidate, kind: "logo", x: 100, y: 100, width: 180 }));
  expect(imported.asset.sourcePageUrl).toBe(candidate.sourcePageUrl); expect(imported.asset.sourceUrl).toMatch(/^https:\/\//);
  const path = join(directory, "public-logo.png");
  await cli("export_file", { format: "png", path, ids: imported.ids });
  const decoded = await loadImage(await readFile(path)); expect(decoded.width).toBeGreaterThan(100); expect(decoded.height).toBeGreaterThan(100);
  await tool("undo"); expect(sceneSchema.parse(await cli("get_scene")).elements).toEqual([]);
  expect(z.object({ assets: z.array(storedAssetSchema) }).parse(await tool("asset_list")).assets.map(asset => asset.id)).toEqual([imported.asset.id]);
}), 90_000);
