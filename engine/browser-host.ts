import { randomUUID } from "node:crypto";
import { z } from "zod";
import { EngineError, browserColorChooserInputSchemas, browserDialogInputSchemas, browserDownloadInputSchemas, browserFileChooserInputSchemas, browserInputSchemas, browserOptionMenuInputSchemas, browserPopupInputSchemas, browserRequestSchema, commandSchemas } from "./protocol";
export { browserInputSchemas } from "./protocol";
const replySchema = z.object({ requestId: z.uuid(), result: z.unknown().optional(),
  error: z.object({ code: z.string().min(1), message: z.string() }).strict().optional() }).strict()
  .refine(reply => Object.hasOwn(reply, "result") !== (reply.error !== undefined), "Provide exactly one of result or error");

export type BrowserOperation = keyof typeof browserInputSchemas;
export type BrowserHostRequest = {
  event: "browser-request";
  requestId: string;
  method: BrowserOperation | `download_${keyof typeof browserDownloadInputSchemas}` | `dialog_${keyof typeof browserDialogInputSchemas}`
    | `popup_${keyof typeof browserPopupInputSchemas}` | `file_chooser_${keyof typeof browserFileChooserInputSchemas}`
    | `option_menu_${keyof typeof browserOptionMenuInputSchemas}` | `color_chooser_${keyof typeof browserColorChooserInputSchemas}` | "popup_inspect" | "popup_screenshot" | "audio";
  params: Record<string, unknown>;
};
type Host = { owner: string; send: (request: BrowserHostRequest) => void };
type Pending = {
  host: Host;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal: AbortSignal | undefined;
  abort: () => void;
};

const unknownOutcome = (reason: string) => `${reason} Its outcome is unknown; do not replay it automatically.`;

/** One local native host, with no retries across cancellation, timeout or reconnect. */
export class BrowserHostBroker {
  private host: Host | undefined;
  private pending = new Map<string, Pending>();
  private closed = false;
  private readonly timeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new RangeError("Browser timeout must be positive and finite");
  }

  attach(owner: string, send: Host["send"]) {
    if (this.closed) throw new EngineError("BROWSER_UNAVAILABLE", "The browser broker is closed");
    if (!owner) throw new EngineError("INVALID_PARAMS", "Browser host owner must be nonempty");
    if (this.host) throw new EngineError("BUSY", "A native browser host is already attached");
    const host = { owner, send };
    this.host = host;
    return () => this.disconnect(host, "The native browser host disconnected after dispatch.");
  }

  async request(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = browserRequestSchema.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { id, popupId, operation, input: params } = request.data;
    const method = popupId !== undefined && operation === "inspect" ? "popup_inspect"
      : popupId !== undefined && operation === "screenshot" ? "popup_screenshot" : operation;
    return this.dispatch(method, { ...(id !== undefined ? { id } : { popupId }), ...params }, signal);
  }

  async requestDownload(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_download.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`download_${action}`, params, signal);
  }

  async requestAudio(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_audio.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { expectedRevision: _revision, ...params } = request.data;
    return this.dispatch("audio", params, signal);
  }

  async requestDialog(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_dialog.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`dialog_${action}`, params, signal);
  }

  async requestPopup(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_popup.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`popup_${action}`, params, signal);
  }

  async requestFileChooser(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_file_chooser.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`file_chooser_${action}`, params, signal);
  }

  async requestOptionMenu(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_option_menu.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`option_menu_${action}`, params, signal);
  }

  async requestColorChooser(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = commandSchemas.browser_color_chooser.safeParse(input);
    if (!request.success) throw new EngineError("INVALID_PARAMS", request.error.message);
    const { action, expectedRevision: _revision, ...params } = request.data;
    return this.dispatch(`color_chooser_${action}`, params, signal);
  }

  private async dispatch(method: BrowserHostRequest["method"], params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new EngineError("CANCELLED", "The browser request was cancelled before dispatch");
    const host = this.host;
    if (this.closed || !host) throw new EngineError("BROWSER_UNAVAILABLE", "No native browser host is attached; open the document in Cutboard Native");
    // A modal can hold normal input acknowledgements while its controls must still progress.
    const limit = method === "dialog_list" || method === "dialog_respond" || method === "popup_list" || method === "popup_select" || method === "popup_close"
      || method === "file_chooser_list" || method === "file_chooser_select" || method === "file_chooser_cancel"
      || method === "option_menu_list" || method === "option_menu_select" || method === "option_menu_cancel"
      || method === "color_chooser_list" || method === "color_chooser_finish" || method === "color_chooser_cancel" ? 36 : 32;
    if (this.pending.size >= limit) throw new EngineError("BUSY", `The native browser already has ${limit} pending requests`);
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const abort = () => this.fail(requestId, new EngineError("CANCELLED", unknownOutcome("The browser request was cancelled after dispatch.")));
      const timer = setTimeout(() => this.fail(requestId,
        new EngineError("BROWSER_TIMEOUT", unknownOutcome("The native browser did not reply before the request timed out."))), this.timeoutMs);
      this.pending.set(requestId, { host, resolve, reject, timer, signal, abort });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try { host.send({ event: "browser-request", requestId, method, params }); }
      catch (error) {
        this.disconnect(host, `The native browser transport failed after dispatch: ${error instanceof Error ? error.message : String(error)}.`);
      }
    });
  }

  complete(owner: string, input: unknown) {
    const host = this.host;
    if (!host || host.owner !== owner) throw new EngineError("FORBIDDEN", "Only the attached native browser host can complete requests");
    const reply = replySchema.safeParse(input);
    if (!reply.success) throw new EngineError("INVALID_PARAMS", reply.error.message);
    const pending = this.pending.get(reply.data.requestId);
    if (!pending || pending.host !== host) throw new EngineError("NOT_FOUND", "Unknown or expired browser request");
    this.remove(reply.data.requestId, pending);
    if (reply.data.error) pending.reject(new EngineError(reply.data.error.code, reply.data.error.message));
    else pending.resolve(reply.data.result);
  }

  close() {
    this.closed = true;
    if (this.host) this.disconnect(this.host, "The document browser broker closed after dispatch.");
  }

  private disconnect(host: Host, reason: string) {
    if (this.host !== host) return;
    this.host = undefined;
    for (const [id, pending] of this.pending) {
      if (pending.host === host) this.fail(id, new EngineError("BROWSER_DISCONNECTED", unknownOutcome(reason)));
    }
  }

  private fail(id: string, error: Error) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.remove(id, pending);
    pending.reject(error);
  }

  private remove(id: string, pending: Pending) {
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener("abort", pending.abort);
  }
}
