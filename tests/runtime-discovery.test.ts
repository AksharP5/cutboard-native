import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { isPrivateRuntimeDirectory } from "../engine/protocol";

const project = resolve(import.meta.dir, "..");
const cliPath = join(project, "agent/cli.ts");
const sourceOptions = ["--tsconfig-override", join(project, "tsconfig.json")];
const uid = process.getuid?.();
const standardRuntime = uid === undefined ? undefined : `/run/user/${uid}`;
const standardAvailable = process.platform === "linux" && uid !== undefined && standardRuntime !== undefined
  && isPrivateRuntimeDirectory(standardRuntime, uid);
const serviceSchema = z.object({ socketPath: z.string(), enginePid: z.number().int().positive(), filePath: z.string() });
const stateSchema = z.object({ enginePid: z.number().int().positive(), filePath: z.string() });

test.skipIf(uid === undefined)("runtime discovery only accepts an owned private real directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-runtime-validation-"));
  try {
    const owned = join(directory, "owned");
    await mkdir(owned, { mode: 0o700 });
    expect(isPrivateRuntimeDirectory(owned, uid!)).toBe(true);
    expect(isPrivateRuntimeDirectory(owned, uid! + 1)).toBe(false);
    await chmod(owned, 0o755);
    expect(isPrivateRuntimeDirectory(owned, uid!)).toBe(false);
    await chmod(owned, 0o700);
    const linked = join(directory, "linked");
    await symlink(owned, linked);
    expect(isPrivateRuntimeDirectory(linked, uid!)).toBe(false);
    await mkdir(join(owned, "nested"), { mode: 0o700 });
    expect(isPrivateRuntimeDirectory(join(linked, "nested"), uid!)).toBe(false);
    await writeFile(join(directory, "file"), "fixture", { mode: 0o700 });
    expect(isPrivateRuntimeDirectory(join(directory, "file"), uid!)).toBe(false);
    expect(isPrivateRuntimeDirectory(join(directory, "missing"), uid!)).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("explicit runtime configuration takes precedence and missing Linux runtime uses cache", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-runtime-config-"));
  const module = new URL("../engine/protocol.ts", import.meta.url).href;
  const environment = { HOME: directory, PATH: Bun.env.PATH ?? "", XDG_CACHE_HOME: join(directory, "cache") };
  try {
    const explicit = Bun.spawn([process.execPath, ...sourceOptions, "-e", `import {runtimeDirectory} from ${JSON.stringify(module)};console.log(runtimeDirectory())`], {
      env: { ...environment, XDG_RUNTIME_DIR: join(directory, "explicit") }, stdout: "pipe", stderr: "pipe",
    });
    expect((await new Response(explicit.stdout).text()).trim()).toBe(join(directory, "explicit", "cutboard-native"));
    expect(await explicit.exited).toBe(0);
    const fallback = Bun.spawn([process.execPath, ...sourceOptions, "-e", `import {runtimeDirectory} from ${JSON.stringify(module)};process.getuid=()=>Number.MAX_SAFE_INTEGER;console.log(runtimeDirectory())`], {
      env: environment, stdout: "pipe", stderr: "pipe",
    });
    expect((await new Response(fallback.stdout).text()).trim()).toBe(join(directory, "cache", "cutboard-native", "cutboard-native"));
    expect(await fallback.exited).toBe(0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test.skipIf(!standardAvailable)("CLI and SDK-default MCP discover the same engine without inherited XDG_RUNTIME_DIR", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-runtime-discovery-"));
  const file = join(directory, "drawing.excalidraw");
  const socket = join(standardRuntime!, "cutboard-native", `${createHash("sha256").update(file).digest("hex").slice(0, 16)}.sock`);
  const environment: Record<string, string> = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_CACHE_HOME: join(directory, "cache") };
  delete environment.XDG_RUNTIME_DIR;
  delete environment.CUTBOARD_SOCKET;
  const privateEnvironment = { XDG_DATA_HOME: environment.XDG_DATA_HOME, XDG_STATE_HOME: environment.XDG_STATE_HOME, XDG_CACHE_HOME: environment.XDG_CACHE_HOME };
  let daemonPid: number | undefined;
  const client = new Client({ name: "cutboard-runtime-test", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...sourceOptions, cliPath, "--file", file, "--no-start", "mcp"], cwd: directory, env: privateEnvironment, stderr: "pipe" });
  async function cli(start: boolean, runtime?: string) {
    const child = Bun.spawn([process.execPath, cliPath, "--file", file, "--json", ...(start ? [] : ["--no-start"]), "serve"], {
      env: runtime ? { ...environment, XDG_RUNTIME_DIR: runtime } : environment, cwd: directory, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(exitCode, stderr).toBe(0);
    return serviceSchema.parse(JSON.parse(stdout));
  }
  try {
    const original = await cli(true, standardRuntime);
    daemonPid = original.enginePid;
    expect(original).toMatchObject({ socketPath: socket, filePath: file });
    expect(await cli(false)).toEqual(original);
    await client.connect(transport);
    expect((await client.listTools()).tools.some(tool => tool.name === "get_state")).toBe(true);
    const result = await client.callTool({ name: "get_state", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(stateSchema.parse(result.structuredContent)).toEqual({ enginePid: daemonPid, filePath: file });
  } finally {
    await client.close();
    if (daemonPid) {
      process.kill(daemonPid, "SIGTERM");
      let stopped = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const status = await readFile(`/proc/${daemonPid}/status`, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; return ""; });
        if (!status || /^State:\s+Z/m.test(status)) { stopped = true; break; }
        await Bun.sleep(20);
      }
      expect(stopped).toBe(true);
    }
    await unlink(`${socket}.log`).catch(error => { if (error.code !== "ENOENT") throw error; });
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);
