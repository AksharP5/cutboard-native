#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defaultDocumentPath, defaultSocketPath, editableDocumentPath } from "../engine/protocol.ts";
import { EngineClient, RemoteError, projectRoot, type ConnectionOptions } from "./client.ts";
import { serveMcp } from "./mcp.ts";
import { serveRpc } from "./rpc.ts";
import { parseDeepLink } from "./deep-link.ts";
import { runtimeIdentity, runtimeIdentitySchema, sameRuntimeIdentity } from "../engine/runtime-identity.ts";
import { executionOrigin, executionOriginSchema, sameExecutionOrigin } from "../engine/runtime-origin.ts";
import { waitForNativeReady } from "./native-ready.ts";

const aliases: Record<string, string> = {
  state: "get_state",
  scene: "get_scene",
  selection: "get_selection",
  tools: "commands",
  create: "create_elements",
  update: "update_elements",
  delete: "delete_elements",
  text: "add_text",
  open: "import_file",
  export: "export_file",
};

const usage = `Usage: cutboard-native [--file PATH] [--socket PATH] COMMAND [JSON | @FILE | -]

  gui                         Open the native GPUI window (default)
  file:///ABSOLUTE_PATH       Open a local drawing from its file association
  cutboard-native://element…   Open a local element or group link
  serve                       Start or connect to the shared document engine
  mcp                         Serve MCP tools over stdin/stdout
  rpc                         Keep one connection for NDJSON stdin/stdout
  commands                    List every available command and its JSON schema
  help [COMMAND]              Show usage or a command's schema
  call METHOD [JSON]          Call any engine command
  METHOD [JSON]               Call an engine command directly

Aliases: state, scene, selection, tools, create, update, delete, text, open, export.
Use @PATH to read JSON from a file, or - to read JSON from stdin.
--json prints compact JSON. --no-start requires an already running engine.
--wait-ready makes gui wait for the native window's first connected frame.

Examples:
  cutboard-native create '{"elements":[{"type":"rectangle","x":100,"y":100,"width":200,"height":120}]}'
  cutboard-native text '{"text":"Hello","x":120,"y":140}'
  cutboard-native call batch @edits.json
  cutboard-native export '{"path":"drawing.svg","format":"svg"}'
  cutboard-native --file drawing.excalidraw mcp
  cutboard-native --file drawing.excalidraw rpc < requests.ndjson
`;

const paramsSchema = z.record(z.string(), z.unknown());
let guiLaunch = false;

async function main(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      file: { type: "string", short: "f" },
      socket: { type: "string" },
      json: { type: "boolean" },
      "no-start": { type: "boolean" },
      "wait-ready": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.version) {
    console.log("cutboard-native 0.1.0");
    return;
  }
  const [command = "gui", ...rest] = positionals;
  guiLaunch = command === "gui" || /^[a-z][a-z\d+.-]*:/i.test(command);
  if (values.help || (command === "help" && !rest.length)) {
    process.stdout.write(usage);
    return;
  }
  const options: ConnectionOptions = { file: values.file, socket: values.socket, start: !values["no-start"] };
  if (/^[a-z][a-z\d+.-]*:/i.test(command)) {
    if (rest.length) throw new Error("A URL must be the only positional argument.");
    if (command.toLowerCase().startsWith("file:")) {
      const url = new URL(command);
      if (url.hostname || url.href.includes("?") || url.href.includes("#")) throw new Error("Drawing file URLs must be local and have no query or fragment.");
      const file = fileURLToPath(url);
      if (file.includes("\0")) throw new Error("Drawing file URLs must not contain null characters.");
      if (options.file && editableDocumentPath(options.file) !== editableDocumentPath(file)) throw new Error("The URL document does not match --file. Open the link without --file.");
      await launchGui({ ...options, file });
      return;
    }
    const link = parseDeepLink(command);
    if (options.file && editableDocumentPath(options.file) !== editableDocumentPath(link.file)) throw new Error("The URL document does not match --file. Open the link without --file.");
    const executable = await nativeExecutable();
    const linkedOptions = { ...options, file: link.file };
    const client = await EngineClient.connect(linkedOptions);
    try {
      const scene = z.object({ revision: z.number(), elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean(), groupIds: z.array(z.string()) })) }).parse(await client.call("get_scene"));
      const ids = scene.elements.filter(element => !element.isDeleted && (link.type === "element" ? element.id === link.id : element.groupIds.includes(link.id))).map(element => element.id);
      if (!ids.length) throw new Error(`The linked ${link.type} ${link.id} does not exist in ${link.file}.`);
      await client.call("select", { expectedRevision: scene.revision, ids });
      await client.call("run_action", { name: "zoomToFitSelectionInViewport" });
    } finally { client.close(); }
    await launchGui(linkedOptions, executable);
    return;
  }
  if (command === "mcp") {
    if (rest.length) throw new Error("mcp does not accept positional arguments. Use --file or --socket to select a document.");
    await serveMcp(options);
    return;
  }
  if (command === "gui") {
    if (rest.length) throw new Error("Use --file PATH to open a drawing.");
    await launchGui(options, undefined, values["wait-ready"]);
    return;
  }
  const client = await EngineClient.connect(options);
  try {
    if (command === "rpc") {
      if (rest.length) throw new Error("rpc reads NDJSON from stdin and does not accept positional arguments.");
      await serveRpc(client);
      return;
    }
    if (command === "serve") {
      if (rest.length) throw new Error("serve does not accept positional arguments.");
      const state = z.object({ enginePid: z.number().int().positive(), filePath: z.string().nullable(), revision: z.number(), engineIdentity: runtimeIdentitySchema, executionOrigin: executionOriginSchema }).parse(await client.call("ping"));
      print({ socketPath: client.socketPath, ...state }, values.json);
      return;
    }
    if (command === "help") {
      if (rest.length !== 1) throw new Error("Usage: cutboard-native help METHOD");
      const method = aliases[rest[0]!] ?? rest[0];
      const manifest = z.object({ commands: z.array(z.object({ name: z.string() }).passthrough()) }).parse(await client.call("commands"));
      const entry = manifest.commands.find((item) => item.name === method);
      if (!entry) throw new Error(`Unknown command ${method}. Run cutboard-native commands to list commands.`);
      print(entry, values.json);
      return;
    }
    const method = command === "call" ? rest.shift() : aliases[command] ?? command;
    if (!method) throw new Error("Usage: cutboard-native call METHOD [JSON | @FILE | -]");
    if (rest.length > 1) throw new Error("Pass command parameters as one JSON object, @PATH, or - for stdin.");
    print(await client.call(method, await readParams(rest[0])), values.json);
  } finally {
    client.close();
  }
}

async function readParams(argument: string | undefined): Promise<Record<string, unknown>> {
  if (argument === undefined) return {};
  const text = argument === "-"
    ? await Bun.stdin.text()
    : argument.startsWith("@") ? await Bun.file(argument.slice(1)).text() : argument;
  try {
    return paramsSchema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`Command parameters must be a JSON object. ${error instanceof Error ? error.message : String(error)}`);
  }
}

function print(value: unknown, compact = false) {
  console.log(JSON.stringify(value ?? null, null, compact ? undefined : 2));
}

async function nativeExecutable() {
  const candidates = process.env.CUTBOARD_BINARY
    ? [resolve(process.env.CUTBOARD_BINARY)]
    : [resolve(projectRoot, "target/release/cutboard-native"), resolve(projectRoot, "target/debug/cutboard-native")];
  // Launch the most recent build, so a debug build made after a release build is the one that runs.
  const built = await Promise.all(candidates.map(path => access(path, constants.X_OK).then(() => stat(path)).then(info => ({ path, modified: info.mtimeMs }), () => null)));
  const executable = built.filter(build => build !== null).sort((left, right) => right.modified - left.modified)[0]?.path;
  if (!executable) throw new Error("Native app is not built. Run cargo build --release in the Cutboard Native repository, then retry.");
  await requireNativeIdentity(executable);
  return executable;
}

async function launchGui(options: ConnectionOptions, verifiedExecutable?: string, waitReady = false) {
  const executable = verifiedExecutable ?? await nativeExecutable();
  const socket = resolve(options.socket ?? defaultSocketPath(options.file));
  const file = resolve(options.file ?? defaultDocumentPath());
  const client = await EngineClient.connect(options);
  client.close();
  const child = spawn(executable, ["--socket", socket, "--file", file, ...(waitReady ? ["--ready-fd", "3"] : [])], {
    cwd: projectRoot,
    detached: true,
    stdio: waitReady ? ["ignore", "ignore", "ignore", "pipe"] : "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  try {
    if (waitReady) await waitForNativeReady(child);
  } finally {
    child.unref();
  }
}

async function requireNativeIdentity(executable: string) {
  // Legacy binaries recognize --help but ignore the new flag. The help flag
  // prevents an identity probe from accidentally opening their graphics app.
  const child = Bun.spawn([executable, "--runtime-info", "--engine-identity", "--help"], { cwd: projectRoot, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  const read = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 16_384) throw new Error("Native identity response exceeds 16 KiB");
        chunks.push(value);
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally { reader.releaseLock(); }
  };
  const stop = () => {
    if (child.exitCode === null) child.kill("SIGKILL");
    for (const reader of readers) void reader.cancel().catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error("Native identity query timed out after 5 seconds")); stop(); }, 5000);
  });
  try {
    const [stdout, stderr, code] = await Promise.race([Promise.all([read(readers[0]!), read(readers[1]!), child.exited]), deadline]);
    const info = z.object({ engineIdentity: runtimeIdentitySchema, executionOrigin: executionOriginSchema }).safeParse(JSON.parse(stdout));
    if (code !== 0 || !info.success || !sameRuntimeIdentity(info.data.engineIdentity) || !sameExecutionOrigin(info.data.executionOrigin)) {
      throw new Error(stderr.trim() || `Expected ${JSON.stringify({ engineIdentity: runtimeIdentity, executionOrigin })}; received ${info.success ? JSON.stringify(info.data) : "no valid runtime info"}`);
    }
  } catch (error) {
    stop();
    await child.exited;
    throw new Error(`Native app ${executable} is outdated or cannot report its engine identity. Run cargo build --release, then retry. ${error instanceof Error ? error.message : String(error)}`);
  } finally { clearTimeout(timer!); }
}

async function notifyStartupError(error: unknown, message: string) {
  if (process.platform !== "linux" || process.env.CUTBOARD_NO_NOTIFICATIONS === "1" || !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const executable = Bun.which("notify-send");
  if (!executable) return;
  const body = error instanceof RemoteError && error.code === "ENGINE_OUTDATED"
    ? "ENGINE_OUTDATED: Save this drawing in its existing window or owning agent, close those clients, then restart that engine and reopen. The existing engine was left running."
    : `${message.replace(/\s+/g, " ").slice(0, 320)}\nRun cutboard-native gui in a terminal for details.`;
  const plain = body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  // AppImage library paths can break the system libnotify executable.
  const { LD_LIBRARY_PATH: _libraries, LD_PRELOAD: _preload, ...env } = process.env;
  try {
    const child = Bun.spawn([executable, "--app-name=Cutboard Native", "--icon=cutboard-native", "--urgency=normal",
      "--hint=boolean:suppress-sound:true", "--expire-time=12000", "--", "Cutboard Native could not open", plain],
    { env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 750, killSignal: "SIGKILL" });
    await child.exited;
  } catch {
    // The original startup error is already on stderr if notifications are unavailable.
  }
}

if (import.meta.main) {
  await main(Bun.argv.slice(2)).catch(async (error: unknown) => {
    const code = error instanceof RemoteError ? `${error.code}: ` : "";
    const message = `${code}${error instanceof Error ? error.message : String(error)}`;
    console.error(`cutboard-native: ${message}`);
    process.exitCode = 1;
    if (guiLaunch) await notifyStartupError(error, message);
  });
}
