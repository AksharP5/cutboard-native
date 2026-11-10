import { createConnection, createServer, type Socket } from "node:net";
import { chmod, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DocumentStore } from "./document";
import { StateSubscription, type DocumentSnapshot } from "./subscription";
import { prepareAssetCommand, sharedAssetStore } from "./assets";
import { sharedLibraryStore, type LibraryStore } from "./library";
import { sharedLocaleStore, type LocaleStore } from "./locale";
import { sharedPreferencesStore, type PreferencesStore } from "./preferences";
import { claimDocument } from "./ownership";
import { isProjectMethod, projectCommand } from "./projects";
import { BrowserHostBroker, type BrowserHostRequest } from "./browser-host";
import { EngineError, defaultDocumentPath, defaultSocketPath, parseParams, parseRequest, type Request, type Response } from "./protocol";

const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_QUEUED_REQUESTS = 64;
export async function startServer(options: { socket?: string; file?: string; autosave?: boolean; library?: LibraryStore; locale?: LocaleStore; preferences?: PreferencesStore } = {}) {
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
  let releaseDocument: (() => Promise<void>) | undefined;
  let disposeStore: (() => void) | undefined;
  const catalogClosers: (() => void)[] = [];
  try {
    const existing = await lstat(path).catch(error => { if (!hasCode(error, "ENOENT")) throw error; return null; });
    if (existing) {
      if (!existing.isSocket()) throw new EngineError("UNSAFE_SOCKET", `Refusing to replace non-socket path: ${path}`);
      if (await isListening(path)) throw new EngineError("ALREADY_RUNNING", `An engine is already listening at ${path}`);
      await unlink(path);
    }
    releaseDocument = await claimDocument(file, path);
    const library = options.library ?? sharedLibraryStore;
    const locale = options.locale ?? sharedLocaleStore;
    const preferences = options.preferences ?? sharedPreferencesStore;
    const store = await DocumentStore.open(file, { library, locale, preferences });
    disposeStore = () => store.dispose();
    const subscribers = new Map<Socket, StateSubscription | null>();
    const clients = new Set<Socket>();
    const assetRequests = new Set<AbortController>();
    const browser = new BrowserHostBroker();
    let browserHost: { owner: string; token: string; socket: Socket; detach: () => void } | undefined;
    let queue: Promise<void> = Promise.resolve();
    let queued = 0;
    let closing = false;
    let autosaveFailed = false;
    const send = (socket: Socket, response: Response | { event: "state"; state: unknown } | ReturnType<StateSubscription["encode"]> | BrowserHostRequest & {hostToken:string}) => {
      if (socket.destroyed) return;
      if (socket.writableLength > MAX_REQUEST_BYTES) { socket.destroy(); return; }
      socket.write(`${JSON.stringify(response)}\n`);
    };
    const broadcast = async () => {
      if (!subscribers.size) return;
      const state = await store.snapshot(undefined, false);
      if (!state.document) throw new Error("Subscription state unexpectedly unchanged");
      for (const [subscriber, cursor] of subscribers) send(subscriber, cursor ? cursor.encode(state) : { event: "state", state });
    };
    let cursorHintQueued = false;
    store.setCursorHintListener(() => {
      if (closing || cursorHintQueued) return;
      cursorHintQueued = true;
      queue = queue.then(async () => {
        cursorHintQueued = false;
        if (!closing && store.flushCursorHint()) await broadcast();
      }).catch(error => {
        for (const subscriber of subscribers.keys()) send(subscriber, { id: null, error: { code: "CURSOR_HINT_FAILED", message: error instanceof Error ? error.message : String(error) } });
      });
    });
    const server = createServer(socket => {
      clients.add(socket);
      const clientId = randomUUID();
      const assetRequest = new AbortController();
      assetRequests.add(assetRequest);
      // Bytes of the current unfinished line; concatenated once when its newline arrives.
      let pending: Buffer[] = [], pendingBytes = 0;
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        if (browserHost?.socket === socket) { browserHost.detach(); browserHost = undefined; }
        assetRequest.abort(new Error("Asset client disconnected"));
        assetRequests.delete(assetRequest);
        clients.delete(socket); subscribers.delete(socket);
        queue = queue.then(async () => {
          const revision = store.revision;
          try { await store.releaseClient(clientId); }
          catch (error) {
            store.persistenceError = `Disconnected editor recovery failed: ${error instanceof Error ? error.message : String(error)}`;
            store.revision++;
            for (const subscriber of subscribers.keys()) send(subscriber, { id: null, error: { code: "RECOVERY_FAILED", message: store.persistenceError } });
          }
          if (store.revision !== revision) {
            try { await broadcast(); }
            catch (error) {
              for (const subscriber of subscribers.keys()) send(subscriber, { id: null, error: { code: "RENDER_FAILED", message: error instanceof Error ? error.message : String(error) } });
            }
          }
        });
      });
      socket.on("data", data => {
        if (closing) { socket.destroy(); return; }
        let chunk = typeof data === "string" ? Buffer.from(data) : data;
        const rejectTooLarge = () => {
          send(socket, { id: null, error: { code: "REQUEST_TOO_LARGE", message: `Maximum request is ${MAX_REQUEST_BYTES} bytes` } }); socket.end(() => socket.destroy());
        };
        let newline;
        while ((newline = chunk.indexOf(10)) >= 0) {
          if (pendingBytes + newline > MAX_REQUEST_BYTES) { rejectTooLarge(); return; }
          const line = Buffer.concat([...pending, chunk.subarray(0, newline)]).toString("utf8");
          pending = []; pendingBytes = 0; chunk = chunk.subarray(newline + 1);
          if (!line.trim()) continue;
          let parsed: Request;
          try { parsed = parseRequest(JSON.parse(line)); }
          catch (error) {
            send(socket, { id: null, error: { code: "INVALID_REQUEST", message: error instanceof Error ? error.message : String(error) } });
            continue;
          }
          if (queued >= MAX_QUEUED_REQUESTS) {
            send(socket, { id: parsed.id, error: { code: "BUSY", message: "Engine request queue is full" } }); continue;
          }
          queued++;
          const enqueue = (request: Request) => { queue = queue.then(async () => {
            const revision = store.revision;
            try {
              if (isProjectMethod(request.method)) {
                const params = parseParams(request.method, request.params);
                if (params.expectedRevision !== undefined && params.expectedRevision !== revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${params.expectedRevision}, current revision is ${revision}`);
                send(socket, { id: request.id, result: await projectCommand(request.method, params.path) });
                return;
              }
              if (request.method === "batch" && parseParams("batch", request.params).commands.some(command => isProjectMethod(command.method))) throw new EngineError("INVALID_PARAMS", "Project and page filesystem operations are not allowed inside a scene batch.");
              let result = await store.execute(request.method, request.params, { clientId, deferSubscriptionSnapshot: request.method === "subscribe" });
              if (request.method === "save") autosaveFailed = false;
              if (options.autosave !== false && !autosaveFailed && !store.hasPendingGesture && !store.ui.editingTextId && store.dirty && store.filePath === resolve(defaultDocumentPath())) {
                try { await store.save({}); }
                catch (error) {
                  autosaveFailed = true;
                  store.persistenceError = error instanceof Error ? error.message : String(error);
                  if (result && typeof result === "object") result = { ...result, persistenceError: store.persistenceError };
                }
              }
              if (store.revision !== revision) await store.persistRecovery();
              if (result && typeof result === "object" && "revision" in result) result = { ...result, revision: store.revision, ...(store.persistenceError ? { persistenceError: store.persistenceError } : {}) };
              if (request.method === "subscribe") {
                result = await store.snapshot(undefined, false);
                subscribers.set(socket, request.params?.incremental === true ? new StateSubscription(result as DocumentSnapshot, {embedPatches:request.params?.embedPatches===true}) : null);
                if (parseParams("subscribe", request.params).browserHost && browserHost?.socket !== socket) {
                  browserHost?.detach();
                  const token = randomUUID();
                  const detach = browser.attach(clientId, request => send(socket, {...request,hostToken:token}));
                  browserHost = {owner:clientId,token,socket,detach};
                }
              }
              send(socket, { id: request.id, result });
              if (store.revision !== revision) await broadcast();
            } catch (error) {
              if (store.revision !== revision) {
                await store.persistRecovery();
                try { await broadcast(); }
                catch (renderError) {
                  for (const subscriber of subscribers.keys()) send(subscriber, { id: null, error: { code: "RENDER_FAILED", message: renderError instanceof Error ? renderError.message : String(renderError) } });
                }
              }
              send(socket, { id: request.id, error: { code: error instanceof EngineError ? error.code : "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } });
            } finally { queued--; }
          }); };
          if (parsed.method === "embed_browser" || parsed.method === "browser_download" || parsed.method === "browser_audio" || parsed.method === "browser_dialog" || parsed.method === "browser_popup" || parsed.method === "browser_file_chooser" || parsed.method === "browser_option_menu" || parsed.method === "browser_color_chooser" || parsed.method === "ui.browser_result") {
            // Validate against the ordered scene, then wait for browser IO outside
            // the document queue so the native host can acknowledge the request.
            queue = queue.then(async () => {
              try {
                if (parsed.method === "ui.browser_result") {
                  const reply = parseParams("ui.browser_result", parsed.params);
                  if (!browserHost || reply.hostToken !== browserHost.token) throw new EngineError("BROWSER_HOST_MISMATCH", "This browser reply belongs to another host.");
                  const {hostToken: _hostToken, expectedRevision: _expectedRevision, ...completion} = reply;
                  browser.complete(browserHost.owner,completion);
                  send(socket,{id:parsed.id,result:{completed:true}}); queued--;
                  return;
                }
                const request = parsed.method === "browser_audio" ? parseParams("browser_audio", parsed.params)
                  : parsed.method === "browser_color_chooser" ? parseParams("browser_color_chooser", parsed.params)
                  : parsed.method === "browser_option_menu" ? parseParams("browser_option_menu", parsed.params)
                  : parsed.method === "browser_file_chooser" ? parseParams("browser_file_chooser", parsed.params)
                  : parsed.method === "browser_dialog" ? parseParams("browser_dialog", parsed.params)
                  : parsed.method === "browser_popup" ? parseParams("browser_popup", parsed.params)
                  : parsed.method === "browser_download" ? parseParams("browser_download", parsed.params) : parseParams("embed_browser",parsed.params);
                if (request.expectedRevision !== undefined && request.expectedRevision !== store.revision) throw new EngineError("REVISION_CONFLICT",`Expected revision ${request.expectedRevision}, current revision is ${store.revision}`);
                let pending: Promise<unknown>;
                if (parsed.method === "browser_color_chooser") pending = browser.requestColorChooser(request, assetRequest.signal);
                else if (parsed.method === "browser_option_menu") pending = browser.requestOptionMenu(request, assetRequest.signal);
                else if (parsed.method === "browser_file_chooser") pending = browser.requestFileChooser(request, assetRequest.signal);
                else if (parsed.method === "browser_popup") pending = browser.requestPopup(request, assetRequest.signal);
                else if (parsed.method === "browser_dialog") pending = browser.requestDialog(request, assetRequest.signal);
                else if ("action" in request) pending = browser.requestDownload(request, assetRequest.signal);
                else if ("operation" in request) {
                  const requiresInteraction = !["restart", "inspect", "screenshot"].includes(request.operation);
                  if (request.id !== undefined) {
                    if (!await store.getEmbedElement(request.id, requiresInteraction ? "interaction" : "display")) throw new EngineError("EMBED_UNAVAILABLE","The embedded content is unavailable or locked.");
                    if (requiresInteraction && store.ui.activeEmbedId !== request.id) throw new EngineError("EMBED_NOT_ACTIVE","Activate this embed with set_active_embed before sending browser input.");
                  }
                  const {expectedRevision: _expectedRevision, ...browserRequest} = request;
                  pending = browser.request(browserRequest, assetRequest.signal);
                } else pending = browser.requestAudio(request, assetRequest.signal);
                void pending.then(result=>send(socket,{id:parsed.id,result})).catch(error=>send(socket,{id:parsed.id,error:{code:error instanceof EngineError?error.code:"BROWSER_FAILED",message:error instanceof Error?error.message:String(error)}})).finally(()=>{queued--;});
              } catch (error) {
                queued--;
                send(socket,{id:parsed.id,error:{code:error instanceof EngineError?error.code:"BROWSER_FAILED",message:error instanceof Error?error.message:String(error)}});
              }
            });
          } else if (["asset_search", "asset_list", "asset_import", "asset_cancel"].includes(parsed.method)) {
            void prepareAssetCommand(parsed.method, parsed.params, assetRequest.signal).then(prepared => {
              if (closing || socket.destroyed) { queued--; return; }
              if (prepared && "result" in prepared) { send(socket, { id: parsed.id, result: prepared.result }); queued--; return; }
              enqueue(prepared ? { ...parsed, method: prepared.method, params: prepared.params } : parsed);
            }).catch(error => {
              queued--;
              send(socket, { id: parsed.id, error: { code: error instanceof EngineError ? error.code : "ASSET_FAILED", message: error instanceof Error ? error.message : String(error) } });
            });
          } else enqueue(parsed);
        }
        if (!chunk.length) return;
        pending.push(chunk); pendingBytes += chunk.length;
        if (pendingBytes > MAX_REQUEST_BYTES) rejectTooLarge();
      });
    });
    const observeCatalog = async (catalog: Pick<typeof sharedAssetStore, "watch">, setRevision: (revision: string) => boolean | Promise<boolean>, code: string, recordError?: (error: unknown) => boolean) => {
      const notifyError = (error: unknown) => {
        for (const subscriber of subscribers.keys()) send(subscriber, { id: null, error: { code, message: error instanceof Error ? error.message : String(error) } });
      };
      const reportError = (error: unknown) => {
        notifyError(error);
        if (recordError && !closing) queue = queue.then(async () => { if (recordError(error)) await broadcast(); }).catch(notifyError);
      };
      const watcher = await catalog.watch(revision => {
        if (closing) return;
        queue = queue.then(async () => { if (await setRevision(revision)) await broadcast(); }).catch(reportError);
      }, reportError);
      catalogClosers.push(watcher.close);
      await setRevision(watcher.revision);
    };
    await observeCatalog(sharedAssetStore, revision => store.setAssetCatalogRevision(revision), "ASSET_CATALOG_FAILED");
    await observeCatalog(library, revision => store.setLibraryRevision(revision), "LIBRARY_CATALOG_FAILED");
    await observeCatalog(locale, async revision => {
      if (store.ui.localeRevision === revision) return false;
      return store.setLocaleRevision((await locale.activate()).localeRevision);
    }, "LOCALE_PREFERENCES_FAILED");
    try { await observeCatalog(preferences, revision => store.refreshPreferences(revision), "PREFERENCES_FAILED", error => store.preferencesFailed(error)); }
    catch (error) { store.preferencesFailed(error); }
    await new Promise<void>((resolveReady, reject) => {
      server.once("error", reject);
      server.listen(path, () => { server.off("error", reject); resolveReady(); });
    });
    await chmod(path, 0o600);
    const close = async () => {
      if (closing) return; closing = true;
      store.dispose();
      browser.close();
      try {
        for (const closeCatalog of catalogClosers) closeCatalog();
        for (const request of assetRequests) request.abort(new Error("Document engine is closing"));
        await queue;
        for (const client of clients) client.destroy();
        await new Promise<void>(done => server.close(() => done()));
        await queue;
        await unlink(path).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
      } finally {
        await releaseDocument?.();
        await unlink(lockPath).catch(error => { if (!hasCode(error, "ENOENT")) throw error; });
      }
    };
    return { store, socketPath: path, server, close };
  } catch (error) { disposeStore?.(); for (const closeCatalog of catalogClosers) closeCatalog(); await releaseDocument?.(); await unlink(lockPath).catch(() => {}); throw error; }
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
