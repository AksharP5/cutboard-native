import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { executionOriginSchema } from "../engine/runtime-origin";
import { runtimeIdentitySchema } from "../engine/runtime-identity";
import { stageRelease } from "../scripts/release";
import { releaseWorkspace } from "./fixtures/release";

const runtimeSchema = z.object({ engineIdentity: runtimeIdentitySchema, executionOrigin: executionOriginSchema });
const serviceSchema = runtimeSchema.extend({ enginePid: z.number().int().positive(), filePath: z.string(), revision: z.number() });
const elementSchema = z.object({ id: z.string(), type: z.string(), x: z.number(), text: z.string().optional(), isDeleted: z.boolean() });
const sceneSchema = z.object({ elements: z.array(elementSchema) });
const stateSchema = z.object({ enginePid: z.number().int().positive(), filePath: z.string(), revision: z.number(), dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(), document: sceneSchema });

test.skipIf(process.env.CUTBOARD_VERIFY_BUILT_RELEASE !== "1")("built release shares its bundled CLI/MCP engine, locales, drawing history, save and PNG export", async () => {
  const workspace = await releaseWorkspace("cutboard-built-release-");
  let launchAttempted = false, stopped = false;
  let daemonPid: number | undefined;
  let mcp: Client | undefined;
  try {
    const release = await stageRelease({ sourceRoot: resolve(import.meta.dir, ".."), releasesRoot: join(workspace.directory, "releases") });
    const bun = join(release.root, "bin/bun"), file = join(workspace.directory, "drawing.excalidraw"), socket = join(workspace.directory, "engine.sock");
    const sourceOptions = ["--tsconfig-override", join(release.root, "tsconfig.json")];
    const cliArgs = [...sourceOptions, join(release.root, "agent/cli.ts"), "--socket", socket, "--file", file];
    const environment = { ...process.env, XDG_DATA_HOME: join(workspace.directory, "data"), XDG_STATE_HOME: join(workspace.directory, "state"), XDG_CACHE_HOME: join(workspace.directory, "cache"), XDG_RUNTIME_DIR: join(workspace.directory, "run"), CUTBOARD_NO_NOTIFICATIONS: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
    await mkdir(environment.XDG_RUNTIME_DIR, { mode: 0o700 });
    const expectedRuntime = { engineIdentity: release.manifest.engineIdentity, executionOrigin: { kind: "release", root: release.root, releaseId: release.releaseId } } satisfies z.infer<typeof runtimeSchema>;

    async function run(command: string[], timeoutMs = 20_000): Promise<unknown> {
      const child = Bun.spawn(command, { cwd: workspace.directory, env: environment, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const readers = [child.stdout.getReader(), child.stderr.getReader()];
      const output = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return Buffer.concat(chunks).toString("utf8");
          size += chunk.value.byteLength;
          if (size > 2 * 1024 * 1024) throw new Error("Built-release command output exceeds 2 MiB");
          chunks.push(chunk.value);
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const [stdout, stderr, code] = await Promise.race([
          Promise.all([output(readers[0]!), output(readers[1]!), child.exited]),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Built-release command timed out: ${command.slice(1).join(" ")}`)), timeoutMs); }),
        ]);
        if (code !== 0) throw new Error(`Built-release command exited ${code}: ${stderr.trim()}`);
        return JSON.parse(stdout);
      } finally {
        if (timer) clearTimeout(timer);
        if (child.exitCode === null) child.kill("SIGKILL");
        await child.exited;
        await Promise.allSettled(readers.map(reader => reader.cancel()));
      }
    }
    const cli = (method: string, params?: Record<string, unknown>) => run([bun, ...cliArgs, "--json", "--no-start", "call", method, JSON.stringify(params ?? {})]);
    expect(runtimeSchema.parse(await run([join(release.root, "target/release/cutboard-native"), "--runtime-info"]))).toEqual(expectedRuntime);
    launchAttempted = true;
    const service = serviceSchema.extend({ socketPath: z.string() }).parse(await run([bun, ...cliArgs, "--json", "serve"], 35_000));
    daemonPid = service.enginePid;
    expect(service).toMatchObject({ ...expectedRuntime, socketPath: socket, filePath: file });
    const { socketPath: _socketPath, ...initialPing } = service;
    expect(serviceSchema.parse(await cli("ping"))).toEqual(initialPing);
    mcp = new Client({ name: "cutboard-built-release", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ command: bun, args: [...cliArgs, "--no-start", "mcp"], cwd: workspace.directory,
      env: Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => typeof entry[1] === "string")), stderr: "pipe" }));
    expect((await mcp.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["canvas_input", "asset_search", "asset_import", "asset_place"]));
    expect(serviceSchema.parse((await mcp.callTool({ name: "ping", arguments: {} })).structuredContent)).toEqual(initialPing);

    const locales = z.object({ language: z.object({ code: z.string() }), translations: z.record(z.string(), z.string()) });
    expect(locales.parse(await cli("get_locales")).language.code).toBe("en");
    const french = locales.parse(await cli("set_language", { code: "fr-FR" }));
    expect(french.language.code).toBe("fr-FR");
    expect(french.translations["buttons.save"]).toBeTruthy();
    expect(JSON.parse(await readFile(join(environment.XDG_DATA_HOME, "cutboard-native/preferences/language.json"), "utf8"))).toEqual({ language: "fr-FR" });
    expect(stateSchema.parse(await cli("get_state"))).toMatchObject({ dirty: false, canUndo: false });

    await cli("create_elements", { elements: [{ id: "release-box", type: "rectangle", x: 40, y: 40, width: 220, height: 100, backgroundColor: "#40c057", fillStyle: "solid" }] });
    const textIds = z.object({ ids: z.array(z.string()).length(1) }).parse(await cli("add_text", { text: "Bundled release", x: 60, y: 70 })).ids;
    const drawing = sceneSchema.parse(await cli("get_scene"));
    expect(drawing.elements.map(element => element.id).sort()).toEqual(["release-box", ...textIds].sort());
    expect(drawing.elements.find(element => element.id === textIds[0])?.text).toBe("Bundled release");
    expect(sceneSchema.parse((await mcp.callTool({ name: "get_scene", arguments: {} })).structuredContent)).toEqual(drawing);
    expect((await mcp.callTool({ name: "undo", arguments: {} })).isError).not.toBe(true);
    expect(sceneSchema.parse(await cli("get_scene")).elements.map(element => element.id)).toEqual(["release-box"]);
    expect(stateSchema.parse(await cli("get_state"))).toMatchObject({ dirty: true, canRedo: true });
    await cli("redo");
    expect(sceneSchema.parse(await cli("get_scene"))).toEqual(drawing);
    await cli("save");
    const saved = sceneSchema.parse(JSON.parse(await readFile(file, "utf8")));
    expect(saved).toEqual(drawing);

    const png = join(workspace.directory, "drawing.png");
    await cli("export_file", { format: "png", path: png });
    const image = await loadImage(await readFile(png));
    expect(image.width).toBeGreaterThanOrEqual(220);
    expect(image.height).toBeGreaterThanOrEqual(100);

    // Validate the live owner and its clean saved drawing before stopping this fixture.
    expect(serviceSchema.parse(await cli("ping"))).toMatchObject({ ...expectedRuntime, enginePid: daemonPid, filePath: file });
    const final = stateSchema.parse(await cli("get_state"));
    expect(final).toMatchObject({ enginePid: daemonPid, filePath: file, dirty: false, canUndo: true, canRedo: false });
    expect(final.revision).toBeGreaterThan(service.revision);
    expect(final.document.elements.filter(element => !element.isDeleted)).toEqual(saved.elements);
    expect((await readFile(`/proc/${daemonPid}/cmdline`, "utf8")).split("\0").filter(Boolean)).toEqual([bun, ...sourceOptions, join(release.root, "engine/server.ts"), "--socket", socket, "--file", file]);
    expect(await realpath(`/proc/${daemonPid}/exe`)).toBe(bun);
    expect(await realpath(`/proc/${daemonPid}/cwd`)).toBe(release.root);
    await mcp.close(); mcp = undefined;
    process.kill(daemonPid, "SIGTERM");
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = await readFile(`/proc/${daemonPid}/status`, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; return ""; });
      if (!status || /^State:\s+Z/m.test(status)) { stopped = true; break; }
      await Bun.sleep(20);
    }
    expect(stopped, `Fixture engine ${daemonPid} did not stop`).toBe(true);
  } finally {
    await mcp?.close();
    if (!launchAttempted || stopped) await workspace.cleanup();
    else console.error(`Built-release fixture preserved at ${workspace.directory}; engine PID ${daemonPid ?? "unknown"} was not proven stopped. Inspect it before cleanup.`);
  }
}, 120_000);
