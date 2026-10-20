import { createConnection, createServer, type Socket } from "node:net";
import { chmod, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { DocumentStore } from "./document";
import { StateSubscription, type DocumentSnapshot } from "./subscription";
import { EngineError, defaultDocumentPath, defaultSocketPath, parseRequest, type Request, type Response } from "./protocol";

const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_QUEUED_REQUESTS = 64;
export async function startServer(options: { socket?: string; file?: string; autosave?: boolean } = {}) {
  const file = resolve(options.file ?? defaultDocumentPath());
  const path = options.socket ?? defaultSocketPath(options.file);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const directory = await lstat(dirname(path));
  if ((directory.mode & 0o077) !== 0 || directory.uid !== process.getuid?.()) throw new EngineError("UNSAFE_SOCKET_DIRECTORY", `Socket directory must be owned by the current user with mode 0700: ${dirname(path)}`);
  if (await isListening(path)) throw new EngineError("ALREADY_RUNNING", `An engine is already listening at ${path}`);
  const lockPath = `${path}.lock`;
  let lock;
  try { lock = await open(lockPath, "wx", 0o600); }
  catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    const pid = Number(await readFile(lockPath, "utf8").catch(() => "0"));
    if (pid > 0 && processAlive(pid)) throw new EngineError("STARTING", `Engine ${pid} already owns ${path}`);
    await unlink(lockPath);
    lock = await open(lockPath, "wx", 0o600);
  }
  await lock.writeFile(String(process.pid));
  await lock.close();
  try {
    const existing = await lstat(path).catch(error => { if (!hasCode(error, "ENOENT")) throw error; return null; });
    if (existing) {
      if (!existing.isSocket()) throw new EngineError("UNSAFE_SOCKET", `Refusing to replace non-socket path: ${path}`);
      if (await isListening(path)) throw new EngineError("ALREADY_RUNNING", `An engine is already listening at ${path}`);
      await unlink(path);
    }
    const store = await DocumentStore.open(file);
    const subscribers = new Map<Socket, StateSubscription | null>();
    const clients = new Set<Socket>();
    let queue: Promise<void> = Promise.resolve();
    let queued = 0;
    let closing = false;
    let autosaveFailed = false;
    const send = (socket: Socket, response: Response | { event: "state"; state: unknown } | ReturnType<StateSubscription["encode"]>) => {
      if (socket.destroyed) return;
      if (socket.writableLength > MAX_REQUEST_BYTES) { socket.destroy(); return; }
      socket.write(`${JSON.stringify(response)}\n`);
    };
    const server = createServer(socket => {
      clients.add(socket);
      let pending = Buffer.alloc(0);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => { clients.delete(socket); subscribers.delete(socket); });
      socket.on("data", chunk => {
        pending = Buffer.concat([pending, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
        if (pending.length > MAX_REQUEST_BYTES) {
          send(socket, { id: null, error: { code: "REQUEST_TOO_LARGE", message: `Maximum request is ${MAX_REQUEST_BYTES} bytes` } }); socket.end(() => socket.destroy()); return;
        }
        let newline;
        while ((newline = pending.indexOf(10)) >= 0) {
          const line = pending.subarray(0, newline).toString("utf8"); pending = pending.subarray(newline + 1);
          if (!line.trim()) continue;
          if (queued >= MAX_QUEUED_REQUESTS) {
            let id: Request["id"] | null = null;
            try { id = parseRequest(JSON.parse(line)).id; } catch {}
            send(socket, { id, error: { code: "BUSY", message: "Engine request queue is full" } }); continue;
          }
          queued++;
          queue = queue.then(async () => {
            let request: Request | undefined;
            try {
              request = parseRequest(JSON.parse(line));
              const revision = store.revision;
              let result = await store.execute(request.method, request.params);
              if (request.method === "save") autosaveFailed = false;
              const gestureCommitted = request.method !== "ui.pointer" || request.params?.phase === "up";
              if (options.autosave !== false && !autosaveFailed && gestureCommitted && !store.ui.editingTextId && store.dirty && store.filePath === resolve(defaultDocumentPath())) {
                try { await store.save({}); }
                catch (error) {
                  autosaveFailed = true;
                  store.persistenceError = error instanceof Error ? error.message : String(error);
                  if (result && typeof result === "object") result = { ...result, persistenceError: store.persistenceError };
                }
              }
              if (result && typeof result === "object" && "revision" in result) result = { ...result, revision: store.revision };
              if (request.method === "subscribe") {
                result = await store.snapshot(undefined, false);
                subscribers.set(socket, request.params?.incremental === true ? new StateSubscription(result as DocumentSnapshot) : null);
              }
              send(socket, { id: request.id, result });
              if (store.revision !== revision && subscribers.size) {
                const state = await store.snapshot(undefined, false);
                if (!state.document) throw new Error("Subscription state unexpectedly unchanged");
                for (const [subscriber, cursor] of subscribers) send(subscriber, cursor ? cursor.encode(state) : { event: "state", state });
              }
            } catch (error) {
              send(socket, { id: request?.id ?? null, error: { code: error instanceof EngineError ? error.code : "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } });
            } finally { queued--; }
          });
        }
      });
    });
    await new Promise<void>((resolveReady, reject) => {
      server.once("error", reject);
      server.listen(path, () => { server.off("error", reject); resolveReady(); });
    });
    await chmod(path, 0o600);
    const close = async () => {
      if (closing) return; closing = true;
      await queue;
      for (const client of clients) client.destroy();
      await new Promise<void>(done => server.close(() => done()));
      await unlink(path).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
      await unlink(lockPath).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
    };
    return { store, socketPath: path, server, close };
  } catch (error) { await unlink(lockPath).catch(() => {}); throw error; }
}
function processAlive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }
function hasCode(error: unknown, code: string) { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
function isListening(path: string) {
  return new Promise<boolean>(done => {
    const socket = createConnection(path);
    const timer = setTimeout(() => { socket.destroy(); done(false); }, 300);
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); done(true); });
    socket.once("error", () => { clearTimeout(timer); done(false); });
  });
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  const options: { socket?: string; file?: string; autosave?: boolean } = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--socket" || flag === "--file") {
      const value = args[++index];
      if (!value) throw new Error(`Missing value after ${flag}`);
      options[flag === "--socket" ? "socket" : "file"] = value;
    } else if (flag === "--no-autosave") options.autosave = false;
    else throw new Error(`Unknown engine argument: ${flag}`);
  }
  startServer(options).then(engine => {
    console.error(`Cutboard engine ready: ${engine.socketPath}`);
    const stop = () => { engine.close().then(() => process.exit(0), error => { console.error(error); process.exit(1); }); };
    process.once("SIGTERM", stop); process.once("SIGINT", stop);
  }).catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(error instanceof EngineError && ["ALREADY_RUNNING", "STARTING"].includes(error.code) ? 0 : 1); });
}
