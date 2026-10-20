import { expect } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

export const project = resolve(import.meta.dir, "../../..");
const python = Bun.env.CUTBOARD_BROWSER_PYTHON ?? Bun.which("python3") ?? "python3";
export const available = process.platform === "linux" && Boolean(Bun.env.DISPLAY)
  && Bun.spawnSync([python, "-c", 'import gi,cairo;gi.require_version("Gtk","3.0");gi.require_version("WebKit2","4.1");from gi.repository import Gtk,WebKit2'], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
const targetSchema = z.object({ popupId: z.string().uuid().nullable(), presentationSerial: z.number().int().nonnegative(), navigationSerial: z.number().int().nonnegative(), generation: z.number().int().nonnegative() });
const frameSchema = z.object({ event: z.literal("frame"), sequence: z.number().int().positive(), generation: z.number().int().nonnegative(), target: targetSchema.optional(), width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384), stride: z.number().int().positive(), byteLength: z.number().int().positive().max(64 * 1024 * 1024) });
const envelopeSchema = z.object({ id: z.union([z.string(), z.number(), z.null()]).optional(), event: z.string().optional(), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string() }).optional() }).passthrough();
export type Frame = z.infer<typeof frameSchema> & { pixels: Buffer };

async function descendants(pid: number): Promise<number[]> {
  const children = (await readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH")) return "";
    throw error;
  })).trim().split(/\s+/).filter(Boolean).map(Number);
  return [...children, ...(await Promise.all(children.map(descendants))).flat()];
}

async function running(pid: number) {
  const status = await readFile(`/proc/${pid}/status`, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH")) return "";
    throw error;
  });
  return Boolean(status) && !/^State:\s+Z/m.test(status);
}

export async function withBrowser(run: (host: {
  ready: Record<string, unknown>;
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  write: (line: string) => void;
  frame: (predicate?: (frame: Frame) => boolean) => Promise<Frame>;
  latest: () => Frame | undefined;
  frameCount: () => number;
  autoAck: (enabled: boolean) => void;
  errors: Array<{ code: string; message: string }>;
  events: Array<Record<string, unknown>>;
  diagnostics: () => string;
  nativeWindows: () => Promise<Array<{ width: number; height: number; overrideRedirect: boolean; inputRectangles: number; focused: boolean; opacity: number | null }>>;
  finish: () => Promise<number>;
}) => Promise<void>, options: { env?: Record<string, string> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-browser-test-"));
  await mkdir(join(directory, "run"), { mode: 0o700 });
  const environment = Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  if (environment.WAYLAND_DISPLAY && !environment.WAYLAND_DISPLAY.startsWith("/")) {
    environment.WAYLAND_DISPLAY = join(environment.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`, environment.WAYLAND_DISPLAY);
  }
  const child = Bun.spawn([python, join(project, "browser/host.py")], {
    cwd: directory, stdin: "pipe", stdout: "pipe", stderr: "pipe",
    env: { ...environment, XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_CACHE_HOME: join(directory, "cache"), XDG_RUNTIME_DIR: join(directory, "run"), GDK_BACKEND: environment.WAYLAND_DISPLAY ? "wayland" : "x11", CUTBOARD_BROWSER_TRACE: "1", ...options.env },
  });
  const owned = new Set<number>();
  const rememberDescendants = async () => {
    for (const pid of await descendants(child.pid)) owned.add(pid);
  };
  const requireStoppedDescendants = async () => {
    // One transient /proc sample must not declare shutdown complete.
    let absent = 0;
    for (let attempt = 0; attempt < 100 && absent < 3; attempt++) {
      absent = (await Promise.all([...owned].map(running))).some(Boolean) ? 0 : absent + 1;
      await Bun.sleep(20);
    }
    expect(absent, `Browser descendants still running: ${[...owned].join(", ")}`).toBe(3);
  };
  let diagnosticTail = "";
  const diagnosticReader = child.stderr.getReader();
  const diagnostic = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await diagnosticReader.read();
      if (chunk.done) break;
      diagnosticTail = (diagnosticTail + decoder.decode(chunk.value, { stream: true })).slice(-16_384);
    }
    return diagnosticTail;
  })();
  const reader = child.stdout.getReader();
  let buffered = Buffer.alloc(0), serial = 0, latest: Frame | undefined, count = 0, automatic = true;
  let streamError: Error | undefined, readingFrame: { received: number; total: number } | null = null;
  const acknowledgements = new Set<Promise<void>>();
  const errors: Array<{ code: string; message: string }> = [];
  const events: Array<Record<string, unknown>> = [];
  const pending = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const readiness = Promise.withResolvers<Record<string, unknown>>();
  const tracing = options.env?.CUTBOARD_BROWSER_QUEUE_DIAGNOSTICS === "1";
  const observeWrites = tracing && Bun.env.CUTBOARD_BROWSER_QUEUE_STATE_ONLY !== "1";
  const writes = new Set<Promise<unknown>>();
  let writeError: string | undefined;
  const write = (line: string) => {
    const written: unknown = child.stdin.write(`${line}\n`);
    const flushed = child.stdin.flush();
    if (!observeWrites) return;
    for (const operation of [written, flushed]) {
      if (!(operation instanceof Promise) || writes.has(operation)) continue;
      writes.add(operation);
      void operation.then(() => writes.delete(operation), error => { writes.delete(operation); writeError = String(error); });
    }
  };
  const stopAcknowledgements = async () => {
    automatic = false;
    await Promise.all(acknowledgements);
    if (streamError) throw streamError;
  };
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    // Explicit close can reap Python before finish() inspects its process tree.
    if (method === "close") { await stopAcknowledgements(); await rememberDescendants(); }
    const id = ++serial;
    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (tracing) console.error("browser-fixture RPC timeout", { id, method, writes: writes.size, writeError, readingFrame, diagnosticTail });
        pending.delete(id); reject(new Error(`Browser ${method} timed out\n${diagnosticTail}`));
      }, 10_000);
      pending.set(id, { method, resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
      write(JSON.stringify({ id, method, params }));
    });
  };
  const refill = async () => {
    const next = await reader.read();
    if (next.done) return false;
    buffered = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
    return true;
  };
  const line = async () => {
    const pieces: Buffer[] = [];
    while (true) {
      const end = buffered.indexOf(10);
      if (end >= 0) {
        pieces.push(buffered.subarray(0, end)); buffered = buffered.subarray(end + 1);
        return Buffer.concat(pieces).toString("utf8");
      }
      pieces.push(buffered);
      if (!await refill()) return undefined;
    }
  };
  const exact = async (length: number) => {
    const pixels = Buffer.allocUnsafe(length);
    let offset = 0;
    readingFrame = { received: 0, total: length };
    while (offset < length) {
      if (!buffered.length && !await refill()) throw new Error("Browser frame ended before its byteLength");
      const take = Math.min(buffered.length, length - offset);
      pixels.set(buffered.subarray(0, take), offset); offset += take; buffered = buffered.subarray(take);
      readingFrame.received = offset;
    }
    readingFrame = null;
    return pixels;
  };
  const stream = (async () => {
    while (true) {
      const next = await line();
      if (next === undefined) break;
      const message = envelopeSchema.parse(JSON.parse(next));
      if (message.event === "frame") {
        const header = frameSchema.parse(message);
        expect(header.byteLength).toBe(header.stride * header.height);
        latest = { ...header, pixels: await exact(header.byteLength) }; count++;
        if (automatic) {
          let acknowledgement: Promise<void>;
          acknowledgement = call("frame_ack", { sequence: header.sequence }).then(() => {}, error => { streamError = error; })
            .finally(() => acknowledgements.delete(acknowledgement));
          acknowledgements.add(acknowledgement);
        }
      } else if (message.event === "ready") readiness.resolve(message);
      else if (message.event === "error" && message.error) { errors.push(message.error); readiness.reject(new Error(message.error.message)); }
      else if (message.event) events.push(message);
      else if (typeof message.id === "number") {
        const request = pending.get(message.id); pending.delete(message.id);
        if (message.error) request?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else request?.resolve(message.result);
      }
    }
    const requests = [...pending].map(([id, request]) => `${id}:${request.method}`).join(", ");
    const error = Object.assign(new Error(`Browser transport closed with ${pending.size} pending request(s) [${requests}]\n${diagnosticTail}`), { code: "BROWSER_CLOSED" });
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  })().catch(error => { streamError = error; readiness.reject(error); for (const request of pending.values()) request.reject(error); pending.clear(); });
  const drain = async (completion: Promise<unknown>, source: ReadableStreamDefaultReader<Uint8Array>) => {
    const complete = await Promise.race([completion.then(() => true), Bun.sleep(500).then(() => false)]);
    // Process closure is checked separately; inherited pipe handles cannot keep
    // fixture cleanup waiting for EOF after the owned processes have stopped.
    if (!complete) await source.cancel();
    await completion;
  };
  const frame = async (predicate: (value: Frame) => boolean = () => true) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (streamError) throw streamError;
      if (latest && predicate(latest)) return latest;
      if (child.exitCode !== null) throw new Error(`Browser exited ${child.exitCode}: ${diagnosticTail}`);
      await Bun.sleep(20);
    }
    throw new Error(`Expected browser frame was not received: ${JSON.stringify(latest && { ...latest, pixels: undefined })}`);
  };
  try {
    const ready = await Promise.race([readiness.promise, child.exited.then(code => { throw new Error(`Browser exited ${code}: ${diagnosticTail}`); })]);
    await run({ ready, call, write, frame, latest: () => latest, frameCount: () => count, autoAck: enabled => { automatic = enabled; }, errors, events,
      diagnostics: () => JSON.stringify({ pid: child.pid, pending: [...pending].map(([id, request]) => ({ id, method: request.method })),
        writesObserved: observeWrites, writes: writes.size, writeError, readingFrame, frames: count, buffered: buffered.length, diagnosticTail }),
      nativeWindows: async () => {
        const inspection = Bun.spawn([python, join(import.meta.dir, "x11-window.py"), String(child.pid)], { env: environment, stdout: "pipe", stderr: "pipe" });
        const [output, diagnostic] = await Promise.all([new Response(inspection.stdout).text(), new Response(inspection.stderr).text()]);
        expect(await inspection.exited).toBe(0); expect(diagnostic).toBe("");
        return z.array(z.object({ width: z.number(), height: z.number(), overrideRedirect: z.boolean(), inputRectangles: z.number(), focused: z.boolean(), opacity: z.number().nullable() })).parse(JSON.parse(output));
      },
      finish: async () => {
        await stopAcknowledgements();
        await rememberDescendants();
        child.stdin.end(); const code = await child.exited;
        await requireStoppedDescendants(); await drain(stream, reader);
        return code;
      },
    });
    if (streamError) throw streamError;
  } catch (error) {
    if (tracing) console.error("browser-fixture original failure", error);
    throw error;
  } finally {
    if (tracing) console.error("browser-fixture cleanup begin", { pid: child.pid, exitCode: child.exitCode });
    automatic = false;
    await rememberDescendants();
    if (child.exitCode === null) {
      if (tracing) console.error("browser-fixture sending SIGTERM", { pid: child.pid });
      child.kill(); await child.exited;
      if (tracing) console.error("browser-fixture helper exited", { exitCode: child.exitCode });
    }
    try { await requireStoppedDescendants(); }
    finally {
      await drain(stream, reader); await drain(diagnostic, diagnosticReader);
      expect(diagnosticTail).not.toContain("Traceback");
      await rm(directory, { recursive: true, force: true });
    }
  }
}
