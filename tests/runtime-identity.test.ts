import { expect, test } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client";
import { dependencyPatchPaths, fingerprintRuntime, runtimeIdentity, runtimeIdentitySchema, runtimeInputs } from "../engine/runtime-identity";
import { executionOrigin } from "../engine/runtime-origin";

const environment = (directory: string, extra: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
  XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"), CUTBOARD_NO_NOTIFICATIONS: "1", ...extra,
});

async function cli(directory: string, args: string[], extra: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), ...args], { cwd: directory, env: environment(directory, extra), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, code };
}

async function executable(directory: string, name: string, script: string) {
  const path = join(directory, name);
  await writeFile(path, `#!${process.execPath}\n${script}\n`);
  await chmod(path, 0o700);
  return path;
}

test("runtime fingerprint observes actual source, dependency and font bytes but ignores timestamps and unrelated files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-identity-inputs-"));
  const files = {
    "engine/runtime.ts": "export const value = 1;", "agent/client.ts": "export const client = 1;",
    "upstream/excalidraw/packages/element/src/shape.ts": "export const shape = 1;",
    "assets/fonts/catalog.json": "{}", "assets/fonts/font-1.ttf": "actual font bytes", "assets/catalog/logos.json": "{}",
    "package.json": JSON.stringify({ patchedDependencies: { "dependency@1": "patches/dependency.patch" } }),
    "patches/dependency.patch": "dependency patch bytes", "bun.lock": "lock", "tsconfig.json": "{}",
  };
  try {
    for (const [path, value] of Object.entries(files).reverse()) { await mkdir(dirname(join(directory, path)), { recursive: true }); await writeFile(join(directory, path), value); }
    const original = fingerprintRuntime(directory);
    expect(runtimeIdentitySchema.parse(original)).toEqual(original);
    expect(Object.isFrozen(runtimeIdentity)).toBe(true);
    expect(runtimeInputs(directory).files).toEqual(Object.keys(files).sort());
    for (const [path, value] of Object.entries(files)) {
      await writeFile(join(directory, path), path === "package.json" ? JSON.stringify({ ...JSON.parse(value), description: "Changed package" }) : `${value} dirty`);
      expect(fingerprintRuntime(directory)).not.toEqual(original);
      await writeFile(join(directory, path), value);
      expect(fingerprintRuntime(directory)).toEqual(original);
    }
    await writeFile(join(directory, "engine/new.ts"), "new untracked source");
    expect(fingerprintRuntime(directory)).not.toEqual(original);
    await rm(join(directory, "engine/new.ts"));
    for (const path of ["README.md", "engine/ignored.test.ts", "upstream/excalidraw/packages/element/tests/shape.ts", "assets/fonts/metrics.json", "browser/page.ts"]) {
      await mkdir(dirname(join(directory, path)), { recursive: true }); await writeFile(join(directory, path), "ignored");
    }
    expect(fingerprintRuntime(directory)).toEqual(original);
    await rm(join(directory, "patches/dependency.patch"));
    expect(() => fingerprintRuntime(directory)).toThrow("dependency.patch");
    await writeFile(join(directory, "patches/dependency.patch"), files["patches/dependency.patch"]);
    const before = runtimeIdentity.fingerprint;
    fingerprintRuntime(directory);
    expect(runtimeIdentity.fingerprint).toBe(before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("identity executable and Cargo output share exact inputs and observe the Bun executable and new source directories", async () => {
  const child = (args: string[]) => Bun.spawn([process.execPath, join(projectRoot, "engine/runtime-identity.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const plain = child([]), cargo = child(["--cargo"]);
  const [json, output, plainCode, cargoCode] = await Promise.all([new Response(plain.stdout).text(), new Response(cargo.stdout).text(), plain.exited, cargo.exited]);
  expect(plainCode).toBe(0); expect(cargoCode).toBe(0);
  expect(JSON.parse(json)).toEqual(runtimeIdentity);
  const lines = output.trim().split("\n");
  expect(lines).toContain("cargo:rerun-if-env-changed=PATH");
  expect(lines).toContain(`cargo:rerun-if-changed=${process.execPath}`);
  expect(lines).toContain("cargo:rerun-if-changed=engine");
  expect(lines).toContain("cargo:rerun-if-changed=agent");
  expect(lines).toContain("cargo:rerun-if-changed=assets/fonts/font-1.ttf");
  for (const path of dependencyPatchPaths(projectRoot)) expect(lines).toContain(`cargo:rerun-if-changed=${path}`);
  expect(lines.at(-1)).toBe(`cargo:rustc-env=CUTBOARD_ENGINE_IDENTITY=${json.trim()}`);
});

test("every new connection validates identity, preserves document-error priority and closes failed handshakes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-identity-handshake-")), socketPath = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  let identity: unknown;
  const methods: string[] = [], sockets = new Set<import("node:net").Socket>();
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8"); let buffer = "";
    socket.on("data", data => {
      buffer += data;
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const { id, method } = z.object({ id: z.number(), method: z.string() }).parse(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1);
        methods.push(method); socket.write(`${JSON.stringify({ id, result: { enginePid: 123, filePath: file, engineIdentity: identity, executionOrigin } })}\n`);
      }
    });
  });
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  try {
    for (identity of [undefined, { ...runtimeIdentity, protocol: runtimeIdentity.protocol + 1 }, { ...runtimeIdentity, fingerprint: "0".repeat(64) }]) {
      await expect(EngineClient.connect({ socket: socketPath, start: false })).rejects.toMatchObject({ code: "ENGINE_OUTDATED" });
    }
    await expect(EngineClient.connect({ socket: socketPath, file: join(directory, "other.excalidraw"), start: false })).rejects.toThrow(`owns ${file}`);
    identity = runtimeIdentity;
    const client = await EngineClient.connect({ socket: socketPath, start: false }); client.close();
    for (let attempt = 0; attempt < 50 && sockets.size; attempt++) await Bun.sleep(5);
    expect(sockets.size).toBe(0);
    expect(methods).toEqual(Array(5).fill("ping"));
  } finally { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); }
});

test("new launcher refuses a stale source daemon before mutation or native launch without interrupting its unsaved text owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-identity-stale-")), fixture = join(directory, "old-source");
  const socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  let daemon: Bun.Subprocess<"ignore", "ignore", "pipe"> | undefined, owner: EngineClient | undefined;
  try {
    await mkdir(fixture);
    for (const path of ["engine", "agent", "patches", "package.json", "bun.lock", "tsconfig.json"]) await cp(join(projectRoot, path), join(fixture, path), { recursive: true });
    for (const path of ["upstream", "assets", "node_modules"]) await symlink(join(projectRoot, path), join(fixture, path));
    const source = join(fixture, "engine/document.ts"); await writeFile(source, `${await readFile(source, "utf8")}\n// Controlled older source identity.\n`);
    const old = z.object({ EngineClient: z.custom<typeof EngineClient>(value => typeof value === "function") }).parse(await import(pathToFileURL(join(fixture, "agent/client.ts")).href));
    daemon = Bun.spawn([process.execPath, "--tsconfig-override", join(fixture, "tsconfig.json"), join(fixture, "engine/server.ts"), "--socket", socket, "--file", file, "--no-autosave"], { cwd: fixture, env: environment(directory), stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    for (let attempt = 0; attempt < 200; attempt++) {
      owner = await old.EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (owner) break;
      if (daemon.exitCode !== null) throw new Error(await new Response(daemon.stderr).text());
      await Bun.sleep(15);
    }
    if (!owner) throw new Error("Controlled stale engine did not start");
    await owner.call("create_elements", { elements: [{ id: "owned", type: "text", text: "Saved", x: 40, y: 50 }] }); await owner.call("save");
    const { sessionId } = z.object({ sessionId: z.string() }).parse(await owner.call("begin_text_edit", { id: "owned" }));
    await owner.call("update_text", { sessionId, text: "Unsaved owned draft" });
    const before = await owner.call("get_state");
    const ping = z.object({ enginePid: z.number(), engineIdentity: runtimeIdentitySchema }).parse(await owner.call("ping"));
    expect(ping.engineIdentity).not.toEqual(runtimeIdentity);
    const record = join(directory, "native-launch.json");
    const binary = await executable(directory, "native", `if(Bun.argv.includes('--engine-identity'))console.log(${JSON.stringify(JSON.stringify({ engineIdentity: runtimeIdentity, executionOrigin }))});else await Bun.write(${JSON.stringify(record)},JSON.stringify(Bun.argv.slice(2)));`);
    for (const command of [["serve"], ["create", '{"elements":[{"type":"rectangle","x":0,"y":0}]}'], ["gui"]]) {
      const result = await cli(directory, ["--socket", socket, "--file", file, "--json", ...command], { CUTBOARD_BINARY: binary });
      expect(result.code).toBe(1); expect(result.stdout).toBe(""); expect(result.stderr).toContain("ENGINE_OUTDATED");
      expect(result.stderr).toContain(String(ping.enginePid)); expect(result.stderr).toContain(socket); expect(result.stderr).toContain(file);
    }
    expect(await Bun.file(record).exists()).toBe(false);
    expect(await owner.call("get_state")).toEqual(before);
    await owner.call("update_text", { sessionId, text: "Original owner still holds its lease" });
    await owner.call("finish_text_edit", { sessionId });
    expect(z.object({ elements: z.array(z.object({ originalText: z.string().optional() })) }).parse(await owner.call("get_scene")).elements[0]?.originalText).toBe("Original owner still holds its lease");
  } finally { owner?.close(); if (daemon) { if (daemon.exitCode === null) daemon.kill("SIGTERM"); await daemon.exited; } await rm(directory, { recursive: true, force: true }); }
}, 30_000);

test("native identity probes reject legacy and stale binaries safely and have a real deadline even when a descendant holds pipes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-native-identity-"));
  const record = join(directory, "native-launched"), descendantPath = join(directory, "descendant.pid");
  let descendant: number | undefined;
  try {
    for (const [name, response] of [["legacy", "Cutboard Native help"], ["stale", JSON.stringify({ ...runtimeIdentity, fingerprint: "0".repeat(64) })]]) {
      const binary = await executable(directory, name!, `if(!Bun.argv.includes('--help'))await Bun.write(${JSON.stringify(record)},'bad graphics launch');console.log(${JSON.stringify(response)});`);
      const result = await cli(directory, ["gui"], { CUTBOARD_BINARY: binary });
      expect(result.code).toBe(1); expect(result.stderr).toContain("cargo build --release"); expect(result.stderr).toContain(binary);
      expect(await Bun.file(record).exists()).toBe(false);
    }
    const binary = await executable(directory, "held-pipe", `const child=Bun.spawn([process.execPath,'-e','await Bun.sleep(15000)'],{stdin:'ignore',stdout:'inherit',stderr:'inherit'});await Bun.write(${JSON.stringify(descendantPath)},String(child.pid));process.exit(0);`);
    const start = performance.now(), result = await cli(directory, ["gui"], { CUTBOARD_BINARY: binary });
    descendant = Number(await readFile(descendantPath, "utf8"));
    expect(result.code).toBe(1); expect(result.stderr).toContain("timed out after 5 seconds");
    expect(performance.now() - start).toBeLessThan(8000);
  } finally {
    if (descendant) { try { process.kill(descendant, "SIGKILL"); } catch (error) { if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error; } }
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

test("native origin preflight rejects matching content from another runtime before owner startup or link selection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-native-origin-")), socket = join(directory, "engine.sock"), file = join(directory, "drawing.excalidraw");
  const record = join(directory, "launched");
  let daemon: Bun.Subprocess<"ignore", "ignore", "pipe"> | undefined, owner: EngineClient | undefined;
  try {
    const info = { engineIdentity: runtimeIdentity, executionOrigin: { kind: "checkout", root: join(directory, "different-runtime") } };
    const binary = await executable(directory, "foreign-native", `if(Bun.argv.includes('--runtime-info'))console.log(${JSON.stringify(JSON.stringify(info))});else await Bun.write(${JSON.stringify(record)},'unexpected launch');`);
    const rejected = await cli(directory, ["--socket", socket, "--file", file, "gui"], { CUTBOARD_BINARY: binary });
    expect(rejected.code).toBe(1); expect(rejected.stderr).toContain("different-runtime");
    expect(await Bun.file(socket).exists()).toBe(false); expect(await Bun.file(file).exists()).toBe(false); expect(await Bun.file(record).exists()).toBe(false);
    daemon = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file, "--no-autosave"], { env: environment(directory), stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    for (let attempt = 0; attempt < 200; attempt++) {
      owner = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (owner) break;
      if (daemon.exitCode !== null) throw new Error(await new Response(daemon.stderr).text());
      await Bun.sleep(15);
    }
    if (!owner) throw new Error("Owned engine did not start");
    await owner.call("create_elements", { elements: [{ id: "target", type: "rectangle", x: 40, y: 50, width: 100, height: 60 }] });
    await owner.call("select", { ids: [] });
    const before = await owner.call("get_state");
    const link = `cutboard-native://element?${new URLSearchParams({ document: file, id: "target", type: "element" })}`;
    const linked = await cli(directory, ["--socket", socket, link], { CUTBOARD_BINARY: binary });
    expect(linked.code).toBe(1); expect(linked.stderr).toContain("different-runtime");
    expect(await owner.call("get_state")).toEqual(before); expect(await Bun.file(record).exists()).toBe(false);
  } finally {
    owner?.close(); if (daemon) { if (daemon.exitCode === null) daemon.kill("SIGTERM"); await daemon.exited; }
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
