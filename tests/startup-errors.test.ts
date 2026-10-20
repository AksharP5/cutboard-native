import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { projectRoot } from "../agent/client";
import { runtimeIdentity } from "../engine/runtime-identity";
import { executionOrigin } from "../engine/runtime-origin";

const notificationSchema = z.object({ args: z.array(z.string()), pid: z.number(), libraryPath: z.null(), preload: z.null() });

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-startup-errors-")), bin = join(directory, "bin");
  await mkdir(bin, { mode: 0o700 });
  const record = join(directory, "notification.json"), file = join(directory, "Drawing with spaces.excalidraw");
  const environment = {
    ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run"),
    PATH: bin, DISPLAY: "cutboard-notification-fixture", CUTBOARD_NO_NOTIFICATIONS: "", CUTBOARD_BINARY: join(directory, "not-built"),
    LD_LIBRARY_PATH: join(directory, "unrelated-app-libraries"), LD_PRELOAD: "",
  };
  const executable = async (name: string, script: string) => {
    const path = join(bin, name);
    await writeFile(path, `#!${process.execPath}\n${script}\n`); await chmod(path, 0o700); return path;
  };
  const notifier = (tail = "") => executable("notify-send", `await Bun.write(${JSON.stringify(record)},JSON.stringify({args:Bun.argv.slice(2),pid:process.pid,libraryPath:process.env.LD_LIBRARY_PATH??null,preload:process.env.LD_PRELOAD??null}));${tail}`);
  const cli = async (args: string[], extra: Record<string, string> = {}) => {
    const child = Bun.spawn([process.execPath, join(projectRoot, "agent/cli.ts"), ...args], {
      cwd: directory, env: { ...environment, ...extra }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, code };
  };
  return { directory, record, file, executable, notifier, cli, notification: async () => notificationSchema.parse(JSON.parse(await readFile(record, "utf8"))) };
}

async function withFixture(run: (setup: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const setup = await fixture();
  try { await run(setup); }
  finally { await rm(setup.directory, { recursive: true, force: true }); }
}

test("GUI, file association and deep-link failures notify silently with application identity; ordinary CLI errors do not", () => withFixture(async setup => {
  await setup.notifier();
  for (const args of [[], ["gui"], [pathToFileURL(setup.file).href], ["cutboard-native://unsupported?document=/tmp/drawing&id=shape&type=element"]]) {
    const result = await setup.cli(args);
    expect(result.code).toBe(1); expect(result.stdout).toBe(""); expect(result.stderr).toStartWith("cutboard-native: ");
    const notification = await setup.notification();
    expect(notification.args.slice(0, 7)).toEqual(["--app-name=Cutboard Native", "--icon=cutboard-native", "--urgency=normal",
      "--hint=boolean:suppress-sound:true", "--expire-time=12000", "--", "Cutboard Native could not open"]);
    expect(notification.args[7]).toContain("Run cutboard-native gui in a terminal");
    expect(notification.args[7]!.length).toBeLessThan(600);
  }
  await rm(setup.record);
  const ordinary = await setup.cli(["--socket", join(setup.directory, "absent.sock"), "--no-start", "scene"]);
  expect(ordinary.code).toBe(1); expect(ordinary.stderr).toContain("No document engine");
  expect(await Bun.file(setup.record).exists()).toBe(false);
  const suppressed = await setup.cli(["gui"], { CUTBOARD_NO_NOTIFICATIONS: "1" });
  expect(suppressed.code).toBe(1); expect(await Bun.file(setup.record).exists()).toBe(false);
}));

test("startup notifications preserve remote error codes, stale-owner guards and escaped error text", () => withFixture(async setup => {
  await setup.notifier();
  const launched = join(setup.directory, "graphics-launched");
  const binary = await setup.executable("native", `if(Bun.argv.includes('--engine-identity'))console.log(${JSON.stringify(JSON.stringify({ engineIdentity: runtimeIdentity, executionOrigin }))});else await Bun.write(${JSON.stringify(launched)},'unexpected graphics launch');`);
  const socketPath = join(setup.directory, "engine.sock"), methods: string[] = [], sockets = new Set<Socket>();
  let mode: "stale" | "message" = "stale";
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", data => {
      buffer += data; let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const request = z.object({ id: z.number(), method: z.string() }).parse(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1);
        methods.push(request.method);
        socket.write(`${JSON.stringify(mode === "stale" ? { id: request.id, result: { enginePid: 123, filePath: setup.file,
          engineIdentity: { ...runtimeIdentity, fingerprint: "0".repeat(64) } } }
          : { id: request.id, error: { code: "FILE_CONFLICT", message: "Cannot open <b>drawing</b> & stale file." } })}\n`);
      }
    });
  });
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  try {
    const args = ["--socket", socketPath, "--file", setup.file, "--no-start", "gui"];
    const stale = await setup.cli(args, { CUTBOARD_BINARY: binary });
    expect(stale.code).toBe(1); expect(stale.stderr).toContain("cutboard-native: ENGINE_OUTDATED:");
    expect(stale.stderr).toContain("Engine 123"); expect(stale.stderr).toContain(socketPath); expect(stale.stderr).toContain(setup.file);
    expect((await setup.notification()).args[7]).toContain("Save this drawing in its existing window or owning agent");
    expect((await setup.notification()).args[7]).toContain("existing engine was left running");
    mode = "message";
    const conflict = await setup.cli(args, { CUTBOARD_BINARY: binary });
    expect(conflict.code).toBe(1); expect(conflict.stderr).toContain("FILE_CONFLICT: Cannot open <b>drawing</b> & stale file.");
    expect((await setup.notification()).args[7]).toContain("FILE_CONFLICT: Cannot open &lt;b&gt;drawing&lt;/b&gt; &amp; stale file.");
    expect(methods).toEqual(["ping", "ping"]);
    expect(await Bun.file(launched).exists()).toBe(false);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}));

test("a missing, failing or hung notifier never replaces or indefinitely delays the original launch error", () => withFixture(async setup => {
  const unavailable = await setup.cli(["gui"]);
  expect(unavailable.code).toBe(1); expect(unavailable.stderr).toContain("Native app is not built");
  await setup.notifier("console.error('Notification service unavailable');process.exit(1);");
  expect(await setup.cli(["gui"])).toEqual(unavailable);
  await setup.notifier("await Bun.sleep(10000);");
  const start = performance.now();
  expect(await setup.cli(["gui"])).toEqual(unavailable);
  expect(performance.now() - start).toBeLessThan(3000);
  const { pid } = await setup.notification();
  expect(() => process.kill(pid, 0)).toThrow();
}), 10_000);
