import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defaultDocumentPath, defaultSocketPath, editableDocumentPath } from "../engine/protocol.ts";
import { runtimeIdentity, runtimeIdentitySchema, sameRuntimeIdentity } from "../engine/runtime-identity.ts";
import { executionOrigin, executionOriginSchema, sameExecutionOrigin } from "../engine/runtime-origin.ts";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));

export type ConnectionOptions = {
  socket?: string;
  file?: string;
  start?: boolean;
};

const responseSchema = z.union([
  z.object({ id: z.union([z.string(), z.number()]), result: z.unknown() }),
  z.object({
    id: z.union([z.string(), z.number()]).nullable(),
    error: z.object({ code: z.union([z.string(), z.number()]), message: z.string() }),
  }),
]);

export class RemoteError extends Error {
  constructor(readonly code: string | number, message: string) {
    super(message);
    this.name = "RemoteError";
  }
}

/** One connection, one document owner. A lost connection never retries a mutation. */
export class EngineClient {
  private sequence = 0;
  private buffer = "";
  private readonly pending = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  private constructor(private readonly socket: Socket, readonly socketPath: string) {
    socket.setEncoding("utf8");
    socket.on("data", (data: string) => this.receive(data));
    socket.on("error", (error) => this.fail(error));
    socket.on("close", () => this.fail(new Error("The document engine disconnected. Reconnect before retrying the operation.")));
  }

  get closed() {
    return this.socket.destroyed;
  }

  static async connect(options: ConnectionOptions = {}): Promise<EngineClient> {
    const file = resolve(options.file ?? defaultDocumentPath());
    const socketPath = resolve(options.socket ?? defaultSocketPath(options.file));
    let socket = await connectIfRunning(socketPath);
    if (!socket && options.start !== false) {
      await startEngine(socketPath, file);
      socket = await connectSocket(socketPath);
    }
    if (!socket) throw new Error(`No document engine at ${socketPath}. Run cutboard-native serve first.`);
    const client = new EngineClient(socket, socketPath);
    try {
      const state = z.object({ filePath: z.string().nullable(), enginePid: z.number().int().positive(), engineIdentity: z.unknown().optional(), executionOrigin: z.unknown().optional() }).parse(await client.call("ping"));
      if (options.file && state.filePath !== editableDocumentPath(file)) {
        throw new Error(`The engine at ${socketPath} owns ${state.filePath ?? "an unsaved document"}, not ${file}. Use another --socket.`);
      }
      const identity = runtimeIdentitySchema.safeParse(state.engineIdentity);
      if (!identity.success || !sameRuntimeIdentity(identity.data)) {
        throw new RemoteError("ENGINE_OUTDATED", `Engine ${state.enginePid} at ${socketPath} owns ${state.filePath ?? "an unsaved document"} and was started with different or older code. Finish editing and save in its existing window or owning agent, close those clients, then restart that engine and retry. No engine was stopped. Expected ${JSON.stringify(runtimeIdentity)}; received ${identity.success ? JSON.stringify(identity.data) : "no valid engine identity"}.`);
      }
      const origin = executionOriginSchema.safeParse(state.executionOrigin);
      if (!origin.success || !sameExecutionOrigin(origin.data)) {
        throw new RemoteError("ENGINE_OUTDATED", `Engine ${state.enginePid} at ${socketPath} owns ${state.filePath ?? "an unsaved document"} from a different runtime location. Finish editing and save through its existing window or owning agent, close those clients, then restart that engine with this runtime. No engine was stopped. Expected ${JSON.stringify(executionOrigin)}; received ${origin.success ? JSON.stringify(origin.data) : "no valid execution origin"}.`);
      }
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.socket.destroyed) return Promise.reject(new Error("The document engine is disconnected."));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Engine command ${method} timed out. Its outcome is unknown; inspect the document before retrying.`));
      }, method === "asset_search" ? 330_000 : 120_000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.write(`${JSON.stringify({ id, method, params: resolveCommandPaths(method, params) })}\n`, (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error);
      });
    });
  }

  close() {
    this.socket.destroy();
    this.fail(new Error("The engine connection closed."));
  }

  private receive(data: string) {
    this.buffer += data;
    let end: number;
    while ((end = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      if (!line.trim()) continue;
      try {
        const value: unknown = JSON.parse(line);
        if (typeof value !== "object" || value === null || !("id" in value)) continue;
        const response = responseSchema.parse(value);
        if (response.id === null && "error" in response) {
          this.fail(new RemoteError(response.error.code, response.error.message));
          this.socket.destroy();
          return;
        }
        const id = typeof response.id === "number" ? response.id : Number(response.id);
        const pending = this.pending.get(id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        if ("error" in response) pending.reject(new RemoteError(response.error.code, response.error.message));
        else pending.resolve(response.result);
      } catch (error) {
        this.fail(new Error(`Invalid engine response: ${error instanceof Error ? error.message : String(error)}`));
        this.socket.destroy();
      }
    }
  }

  private fail(error: Error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function resolveCommandPaths(method: string, params: Record<string, unknown>): Record<string, unknown> {
  let resolved = typeof params.path === "string" ? { ...params, path: resolve(params.path) } : params;
  if ((method === "add_images" || method === "browser_file_chooser" && params.action === "select")
    && Array.isArray(params.paths) && params.paths.every(path => typeof path === "string")) {
    resolved = { ...resolved, paths: params.paths.map(path => path.length ? resolve(path) : path) };
  }
  if (method !== "batch" || !Array.isArray(params.commands)) return resolved;
  return {
    ...resolved,
    commands: params.commands.map((command: unknown) => {
      if (typeof command !== "object" || command === null || !("method" in command) || typeof command.method !== "string") return command;
      if (!("params" in command) || typeof command.params !== "object" || command.params === null || Array.isArray(command.params)) return command;
      return { ...command, params: resolveCommandPaths(command.method, command.params as Record<string, unknown>) };
    }),
  };
}

function connectSocket(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const timer = setTimeout(() => socket.destroy(new Error(`Connection to ${path} timed out.`)), 1000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

async function connectIfRunning(path: string) {
  return connectSocket(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ECONNREFUSED")) return undefined;
    throw error;
  });
}

async function startEngine(socketPath: string, file: string) {
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
  const lock = `${socketPath}.start`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const existing = await connectIfRunning(socketPath);
    if (existing) {
      existing.destroy();
      return;
    }
    const acquired = await mkdir(lock, { mode: 0o700 }).then(() => true).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      return false;
    });
    if (!acquired) {
      await removeAbandonedLock(lock);
      await Bun.sleep(50);
      continue;
    }
    try {
      await writeFile(`${lock}/pid`, String(process.pid), { mode: 0o600 });
      const logPath = `${socketPath}.log`;
      const log = openSync(logPath, "a", 0o600);
      let launchError: Error | undefined;
      const child = spawn(process.execPath, ["--tsconfig-override", resolve(projectRoot, "tsconfig.json"), resolve(projectRoot, "engine/server.ts"), "--socket", socketPath, "--file", file], {
        cwd: projectRoot,
        detached: true,
        stdio: ["ignore", log, log],
      });
      child.on("error", (error) => { launchError = error; });
      child.unref();
      closeSync(log);
      while (Date.now() < deadline) {
        if (launchError) throw launchError;
        const ready = await connectIfRunning(socketPath);
        if (ready) {
          ready.destroy();
          return;
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          const logText = await readFile(logPath, "utf8").catch(() => "");
          throw new Error(`Document engine failed to start. ${logText.slice(-4000).trim() || `See ${logPath}.`}`);
        }
        await Bun.sleep(50);
      }
      throw new Error(`Document engine did not become ready within 30 seconds. See ${logPath}.`);
    } finally {
      await unlink(`${lock}/pid`);
      await rmdir(lock);
    }
  }
  throw new Error(`Another client is starting the document engine at ${socketPath}. Startup did not finish within 30 seconds.`);
}

async function removeAbandonedLock(lock: string) {
  const pid = Number(await readFile(`${lock}/pid`, "utf8").catch(() => ""));
  if (Number.isSafeInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0);
      return;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
    await unlink(`${lock}/pid`).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(lock).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    return;
  }
  // A launcher can die between creating the directory and writing its PID.
  const info = await stat(lock).catch(() => undefined);
  if (info && Date.now() - info.mtimeMs > 30_000) await rmdir(lock).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
}
