import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const project = resolve(import.meta.dir, "..");
const python = Bun.env.CUTBOARD_BROWSER_PYTHON ?? Bun.which("python3") ?? "python3";
const available = process.platform === "linux" && Boolean(Bun.env.DISPLAY)
  && Bun.spawnSync([python, "-c", 'import gi,cairo;gi.require_version("Gtk","3.0");gi.require_version("WebKit2","4.1");from gi.repository import Gtk,WebKit2'], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
const frameSchema = z.object({ event: z.literal("frame"), sequence: z.number().int().positive(), generation: z.number().int().nonnegative(), width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384), stride: z.number().int().positive(), byteLength: z.number().int().positive().max(64 * 1024 * 1024) });
const envelopeSchema = z.object({ id: z.union([z.string(), z.number(), z.null()]).optional(), event: z.string().optional(), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string() }).optional() }).passthrough();
type Frame = z.infer<typeof frameSchema> & { pixels: Buffer };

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

async function withBrowser(run: (host: {
  ready: Record<string, unknown>;
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  write: (line: string) => void;
  frame: (predicate?: (frame: Frame) => boolean) => Promise<Frame>;
  latest: () => Frame | undefined;
  frameCount: () => number;
  autoAck: (enabled: boolean) => void;
  errors: Array<{ code: string; message: string }>;
  nativeWindows: () => Promise<Array<{ width: number; height: number; overrideRedirect: boolean; inputRectangles: number; focused: boolean; opacity: number | null }>>;
  finish: () => Promise<number>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-browser-test-"));
  await mkdir(join(directory, "run"), { mode: 0o700 });
  const environment = Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  if (environment.WAYLAND_DISPLAY && !environment.WAYLAND_DISPLAY.startsWith("/")) {
    environment.WAYLAND_DISPLAY = join(environment.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`, environment.WAYLAND_DISPLAY);
  }
  const child = Bun.spawn([python, join(project, "browser/host.py")], {
    cwd: directory, stdin: "pipe", stdout: "pipe", stderr: "pipe",
    env: { ...environment, XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_CACHE_HOME: join(directory, "cache"), XDG_RUNTIME_DIR: join(directory, "run"), GDK_BACKEND: environment.WAYLAND_DISPLAY ? "wayland" : "x11", CUTBOARD_BROWSER_TRACE: "1" },
  });
  let diagnosticTail = "";
  const diagnostic = (async () => {
    const decoder = new TextDecoder(), reader = child.stderr.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      diagnosticTail = (diagnosticTail + decoder.decode(chunk.value, { stream: true })).slice(-16_384);
    }
    return diagnosticTail;
  })();
  const reader = child.stdout.getReader();
  let buffered = Buffer.alloc(0), serial = 0, latest: Frame | undefined, count = 0, automatic = true;
  const errors: Array<{ code: string; message: string }> = [];
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const readiness = Promise.withResolvers<Record<string, unknown>>();
  const write = (line: string) => { child.stdin.write(`${line}\n`); child.stdin.flush(); };
  const call = (method: string, params: Record<string, unknown> = {}) => {
    const id = ++serial;
    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`Browser ${method} timed out\n${diagnosticTail}`)); }, 10_000);
      pending.set(id, { resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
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
    while (offset < length) {
      if (!buffered.length && !await refill()) throw new Error("Browser frame ended before its byteLength");
      const take = Math.min(buffered.length, length - offset);
      pixels.set(buffered.subarray(0, take), offset); offset += take; buffered = buffered.subarray(take);
    }
    return pixels;
  };
  let streamError: Error | undefined;
  const stream = (async () => {
    while (true) {
      const next = await line();
      if (next === undefined) break;
      const message = envelopeSchema.parse(JSON.parse(next));
      if (message.event === "frame") {
        const header = frameSchema.parse(message);
        expect(header.byteLength).toBe(header.stride * header.height);
        latest = { ...header, pixels: await exact(header.byteLength) }; count++;
        if (automatic) void call("frame_ack", { sequence: header.sequence }).catch(error => { streamError = error; });
      } else if (message.event === "ready") readiness.resolve(message);
      else if (message.event === "error" && message.error) { errors.push(message.error); readiness.reject(new Error(message.error.message)); }
      else if (typeof message.id === "number") {
        const request = pending.get(message.id); pending.delete(message.id);
        if (message.error) request?.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else request?.resolve(message.result);
      }
    }
  })().catch(error => { streamError = error; readiness.reject(error); for (const request of pending.values()) request.reject(error); pending.clear(); });
  const frame = async (predicate: (value: Frame) => boolean = () => true) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (streamError) throw streamError;
      if (latest && predicate(latest)) return latest;
      if (child.exitCode !== null) throw new Error(`Browser exited ${child.exitCode}: ${await diagnostic}`);
      await Bun.sleep(20);
    }
    throw new Error(`Expected browser frame was not received: ${JSON.stringify(latest && { ...latest, pixels: undefined })}`);
  };
  try {
    const ready = await Promise.race([readiness.promise, child.exited.then(async code => { throw new Error(`Browser exited ${code}: ${await diagnostic}`); })]);
    await run({ ready, call, write, frame, latest: () => latest, frameCount: () => count, autoAck: enabled => { automatic = enabled; }, errors,
      nativeWindows: async () => {
        const inspection = Bun.spawn([python, join(import.meta.dir, "fixtures/browser/x11-window.py"), String(child.pid)], { env: environment, stdout: "pipe", stderr: "pipe" });
        const [output, diagnostic] = await Promise.all([new Response(inspection.stdout).text(), new Response(inspection.stderr).text()]);
        expect(await inspection.exited).toBe(0); expect(diagnostic).toBe("");
        return z.array(z.object({ width: z.number(), height: z.number(), overrideRedirect: z.boolean(), inputRectangles: z.number(), focused: z.boolean(), opacity: z.number().nullable() })).parse(JSON.parse(output));
      },
      finish: async () => {
        const owned = await descendants(child.pid);
        child.stdin.end(); const code = await child.exited; await stream;
        // One transient /proc sample must not declare shutdown complete.
        let absent = 0;
        for (let attempt = 0; attempt < 100 && absent < 3; attempt++) {
          absent = (await Promise.all(owned.map(running))).some(Boolean) ? 0 : absent + 1;
          await Bun.sleep(20);
        }
        expect(absent, `Browser descendants still running: ${owned.join(", ")}`).toBe(3);
        return code;
      },
    });
    if (streamError) throw streamError;
  } finally {
    if (child.exitCode === null) { child.kill(); await child.exited; }
    await stream;
    expect(await diagnostic).not.toContain("Traceback");
    await rm(directory, { recursive: true, force: true });
  }
}

const childStateSchema = z.object({ count: z.number(), text: z.string(), scroll: z.number(), buttons: z.number(), trusted: z.array(z.boolean()), pulses: z.number(), gl: z.boolean(), glPixel: z.array(z.number()), videoTime: z.number(), videoEnded: z.boolean() });
const stateSchema = z.object({ child: childStateSchema, width: z.number(), height: z.number(), dpr: z.number() });
const position = (x: number, y: number) => ({ x: 120 + 170 + Math.cos(Math.PI / 15) * (x - 170) - Math.sin(Math.PI / 15) * (y - 180), y: 65 + 180 + Math.sin(Math.PI / 15) * (x - 170) + Math.cos(Math.PI / 15) * (y - 180) });

test.skipIf(!available)("replacement loads are not completed by cancellation of the previous navigation", async () => {
  const requested = Promise.withResolvers<void>(), response = Promise.withResolvers<Response>();
  const replacementRequested = Promise.withResolvers<void>(), replacementResponse = Promise.withResolvers<Response>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/replacement.js") { replacementRequested.resolve(); return replacementResponse.promise; }
    requested.resolve(); return response.promise;
  } });
  const html = await Bun.file(join(project, "assets/browser-page.html")).text();
  try {
    await withBrowser(async ({ call, errors, finish }) => {
      expect(await Promise.all([
        call("load", { html, width: 640, height: 480, dpr: 1, generation: 1 }),
        call("evaluate", { script: "typeof window.cutboardEmbeds?.update" }),
      ])).toEqual([{ generation: 1 }, "function"]);
      const originalPath = await call("evaluate", { script: "location.pathname" });
      await call("evaluate", { script: `location.href='http://127.0.0.1:${server.port}/pending';null` });
      await requested.promise;
      const replacementHtml = html.replace("</head>", `<script src="http://127.0.0.1:${server.port}/replacement.js"></script></head>`);
      const loading = call("load", { html: replacementHtml, width: 640, height: 480, dpr: 1, generation: 2 });
      const results = Promise.all([
        loading,
        call("evaluate", { script: "typeof window.cutboardEmbeds?.update" }),
      ]);
      await replacementRequested.promise;
      expect(await Promise.race([loading.then(() => "finished"), Bun.sleep(50).then(() => "loading")])).toBe("loading");
      replacementResponse.resolve(new Response("", { headers: { "content-type": "text/javascript" } }));
      expect(await results).toEqual([{ generation: 2 }, "function"]);
      expect(await call("evaluate", { script: "location.pathname" })).not.toEqual(originalPath);
      expect(await call("evaluate", { script: "new URL('fixture.png',document.baseURI).href" })).toBe("http://cutboard-native.localhost/fixture.png");
      expect(errors).toEqual([]);
      expect(await finish()).toBe(0);
    });
  } finally { response.resolve(new Response("")); replacementResponse.resolve(new Response("")); await server.stop(true); }
}, 15_000);

test.skipIf(!available)("live browser helper keeps opaque iframe input, media, WebGL and fractional DPR inside a damage-driven view", async () => {
  const video = Bun.file(join(import.meta.dir, "fixtures/browser/silent.webm"));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(video, { headers: { "content-type": "video/webm" } }) });
  try {
    await withBrowser(async ({ ready, call, frame, errors, nativeWindows, finish }) => {
      expect(ready.muted).toBe(true);
      expect(ready.windowingSystem).toBe("x11");
      const child = `<!doctype html><style>body{margin:0;background:#e4efff}button{position:absolute;left:16px;top:16px;width:120px;height:40px}input{position:absolute;left:16px;top:64px;width:210px;height:32px}#scroll{position:absolute;left:16px;top:110px;width:270px;height:95px;overflow:auto}#long{height:900px;background:linear-gradient(#fff,#56c)}</style><button id="counter">Count 0</button><input id="entry"><div id="scroll"><div id="long">Scroll</div></div><video id="video" muted playsinline style="position:absolute;left:16px;top:220px;width:140px;height:90px" src="http://127.0.0.1:${server.port}/silent.webm"></video><canvas id="gpu" width="140" height="90" style="position:absolute;left:180px;top:220px"></canvas><script>
let count=0,pulses=0,buttons=-1,trusted=[];const scroller=document.getElementById('scroll'),gl=gpu.getContext('webgl',{preserveDrawingBuffer:true}),pixel=new Uint8Array(4);if(gl){gl.clearColor(1,0,1,1);gl.clear(gl.COLOR_BUFFER_BIT);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)}
function report(){parent.postMessage({count,text:entry.value,scroll:scroller.scrollTop,buttons,trusted,pulses,gl:!!gl,glPixel:Array.from(pixel),videoTime:video.currentTime,videoEnded:video.ended},'*')}
counter.onclick=e=>{count++;trusted.push(e.isTrusted);counter.textContent='Count '+count;video.play();report()};entry.oninput=e=>{trusted.push(e.isTrusted);report()};scroller.onscroll=e=>{trusted.push(e.isTrusted);report()};video.ontimeupdate=report;video.onended=report;
addEventListener('mousemove',e=>{buttons=e.buttons;report()});
addEventListener('mousedown',e=>{buttons=e.buttons;report()});
addEventListener('message',e=>{if(e.data==='report')report();if(e.data==='animate'){let left=30;function step(){pulses++;counter.style.background=pulses%2?'#fc9':'#9cf';report();if(--left)requestAnimationFrame(step)}step()}});report();</script>`;
      const html = `<!doctype html><style>html,body{margin:0;background:transparent}#clip{position:absolute;left:120px;top:65px;width:340px;height:360px;transform:rotate(12deg);border-radius:24px;overflow:hidden}iframe{width:340px;height:360px;border:0}</style><div id="clip"><iframe id="embed" sandbox="allow-scripts allow-forms" srcdoc="${child.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe></div><script>window.latest=null;addEventListener('message',e=>{window.latest={child:e.data,width:innerWidth,height:innerHeight,dpr:devicePixelRatio}})</script>`;
      expect(await call("load", { html, width: 1280, height: 720, dpr: 1.5, generation: 1 })).toEqual({ generation: 1 });
      await frame(value => value.generation === 1 && value.width === 1920 && value.height === 1080);
      const state = async () => stateSchema.parse(await call("evaluate", { script: "window.latest" }));
      const wait = async (predicate: (value: z.infer<typeof stateSchema>) => boolean) => {
        for (let attempt = 0; attempt < 100; attempt++) { const value = await state(); if (predicate(value)) return value; await Bun.sleep(50); }
        throw new Error(`Browser fixture did not reach its expected state: ${JSON.stringify(await state())}`);
      };
      const click = async (x: number, y: number) => {
        await call("pointer", { phase: "move", ...position(x, y) });
        await call("pointer", { phase: "down", ...position(x, y) });
        await call("pointer", { phase: "up", ...position(x, y) });
      };
      await call("focus", { focused: true }); await click(75, 36);
      await wait(value => value.child.count === 1);
      await call("pointer", { phase: "down", ...position(100, 80) });
      expect((await wait(value => value.child.buttons === 1)).child.buttons).toBe(1);
      await call("focus", { focused: false });
      await call("pointer", { phase: "move", ...position(130, 85) });
      expect((await wait(value => value.child.buttons === 0)).child.buttons).toBe(0);
      await call("focus", { focused: true });
      await click(100, 80);
      const typing: Promise<unknown>[] = [];
      for (const character of "native Input") {
        const input = character === "I" ? { key: "i", text: "I", shift: true } : { key: character };
        typing.push(call("key", { phase: "down", ...input }), call("key", { phase: "up", ...input }));
      }
      await Promise.all(typing);
      await wait(value => value.child.text === "native Input");
      for (const [key, modifier] of [["Control", "ctrl"], ["Alt", "alt"], ["Shift", "shift"], ["Meta", "meta"]] as const) {
        await call("key", { phase: "down", key, [modifier]: true }); await call("key", { phase: "up", key });
      }
      await call("key", { phase: "down", key: "a", ctrl: true }); await call("key", { phase: "up", key: "a", ctrl: true });
      await call("key", { phase: "down", key: "Unidentified", text: "replaced" });
      await wait(value => value.child.text === "replaced");
      await call("scroll", { ...position(120, 155), deltaY: 180 });
      await wait(value => value.child.scroll > 0);
      await call("evaluate", { script: "document.getElementById('clip').style.display='none'" });
      await Bun.sleep(100);
      await call("evaluate", { script: "document.getElementById('clip').style.display='block';document.getElementById('embed').contentWindow.postMessage('report','*')" });
      const retained = await wait(value => value.child.count === 1 && value.child.text === "replaced" && value.child.scroll > 0);
      expect(retained).toMatchObject({ width: 1280, height: 720, dpr: 1.5, child: { gl: true, glPixel: [255, 0, 255, 255] } });
      expect(retained.child.trusted.every(Boolean)).toBe(true);
      expect(await nativeWindows()).toContainEqual({ width: 1920, height: 1080, overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
      const pixel = position(250, 265);
      const image = await frame(value => {
        const offset = Math.floor(pixel.y * 1.5) * value.stride + Math.floor(pixel.x * 1.5) * 4;
        return value.generation === 1 && value.pixels.subarray(offset, offset + 4).equals(Buffer.from([255, 0, 255, 255]));
      });
      const offset = Math.floor(pixel.y * 1.5) * image.stride + Math.floor(pixel.x * 1.5) * 4;
      expect([...image.pixels.subarray(offset, offset + 4)]).toEqual([255, 0, 255, 255]);
      const screenshot = z.object({ format: z.literal("png"), mimeType: z.literal("image/png"), data: z.string(), width: z.number(), height: z.number() }).parse(await call("screenshot"));
      const png = await loadImage(Buffer.from(screenshot.data, "base64"));
      expect([png.width, png.height]).toEqual([1920, 1080]);
      const canvas = createCanvas(png.width, png.height), context = canvas.getContext("2d"); context.drawImage(png, 0, 0);
      expect([...context.getImageData(Math.floor(pixel.x * 1.5), Math.floor(pixel.y * 1.5), 1, 1).data]).toEqual([255, 0, 255, 255]);
      await call("evaluate", { script: "document.getElementById('embed').contentWindow.postMessage('animate','*')" });
      await wait(value => value.child.pulses === 30);
      const played = await wait(value => value.child.videoEnded);
      expect(played.child.videoTime).toBeGreaterThanOrEqual(2.9);
      expect(errors).toEqual([]);
      expect(await finish()).toBe(0);
    });
  } finally { await server.stop(true); }
}, 30_000);

test.skipIf(!available)("browser frames obey acknowledgements, recover after bad requests, resize by generation and stop at EOF", () => withBrowser(async ({ call, frame, latest, frameCount, autoAck, write, errors, nativeWindows, finish }) => {
  autoAck(false);
  await call("load", { html: "<!doctype html><style>body{margin:0;background:#123456}</style><div>Static page</div>", width: 640, height: 480, dpr: 1, generation: 3 });
  const held = await frame(value => value.generation === 3);
  await call("evaluate", { script: "document.body.style.background='#abcdef'" });
  await Bun.sleep(200);
  expect(frameCount()).toBe(1);
  await expect(call("frame_ack", { sequence: held.sequence + 1 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(call("resize", { width: 16384, height: 16384, dpr: 1, generation: 4 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(call("pointer", { phase: "down", x: 1, y: 1, shift: "bad" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  write("{");
  expect(await call("evaluate", { script: "console.log('fixture console stays off protocol stdout');({width:innerWidth,color:getComputedStyle(document.body).backgroundColor})" })).toEqual({ width: 640, color: "rgb(171, 205, 239)" });
  await call("frame_ack", { sequence: held.sequence });
  const changed = await frame(value => value.sequence > held.sequence);
  expect([...changed.pixels.subarray(0, 4)]).toEqual([239, 205, 171, 255]);
  autoAck(true); await call("frame_ack", { sequence: changed.sequence });
  await Bun.sleep(250); const baseline = frameCount(); await Bun.sleep(350);
  expect(frameCount()).toBe(baseline);
  await call("resize", { width: 800, height: 500, dpr: 1.5, generation: 5 });
  const resized = await frame(value => value.generation === 5 && value.width === 1200 && value.height === 750);
  expect(resized.byteLength).toBe(1200 * 750 * 4);
  expect(await call("evaluate", { script: "({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})" })).toEqual({ width: 800, height: 500, dpr: 1.5 });
  expect(latest()?.generation).toBe(5);
  expect(await nativeWindows()).toContainEqual({ width: 1200, height: 750, overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  expect(errors).toEqual([]);
  expect(await finish()).toBe(0);
}), 20_000);

test.skipIf(!available)("browser caps pending commands without delaying frame acknowledgements or close", async () => {
  const release = Promise.withResolvers<Response>(), closing = Promise.withResolvers<Response>();
  const loading = Promise.withResolvers<void>(), loadingToClose = Promise.withResolvers<void>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/release.js") { loading.resolve(); return release.promise; }
    loadingToClose.resolve(); return closing.promise;
  } });
  try {
    await withBrowser(async ({ call, frame, autoAck, write, errors, finish }) => {
      autoAck(false);
      await call("load", { html: "<!doctype html><body>Initial page</body>", width: 320, height: 240, dpr: 1, generation: 1 });
      const held = await frame();
      const stalled = call("load", { html: `<!doctype html><script>window.executed=[]</script><script src="http://127.0.0.1:${server.port}/release.js"></script>`, width: 320, height: 240, dpr: 1, generation: 2 });
      await loading.promise;
      let completed = 0;
      const queued = Array.from({ length: 63 }, (_, index) => call("evaluate", { script: `window.executed.push(${index})` }).then(value => { completed++; return value; }));
      await expect(call("evaluate", { script: "window.executed.push('rejected')" })).rejects.toMatchObject({ code: "BUSY" });
      expect(completed).toBe(0);
      await call("frame_ack", { sequence: held.sequence });
      expect(completed).toBe(0);
      release.resolve(new Response("", { headers: { "content-type": "text/javascript" } }));
      expect(await stalled).toEqual({ generation: 2 });
      expect(await Promise.all(queued)).toEqual(Array.from({ length: 63 }, (_, index) => index + 1));
      expect(await call("evaluate", { script: "window.executed" })).toEqual(Array.from({ length: 63 }, (_, index) => index));

      write(JSON.stringify({ id: "closing-load", method: "load", params: { html: `<!doctype html><script src="http://127.0.0.1:${server.port}/close.js"></script>`, width: 320, height: 240, dpr: 1, generation: 3 } }));
      await loadingToClose.promise;
      for (let index = 0; index < 63; index++) write(JSON.stringify({ id: `closing-queued-${index}`, method: "evaluate", params: { script: "0" } }));
      await expect(call("evaluate", { script: "0" })).rejects.toMatchObject({ code: "BUSY" });
      expect(await call("close")).toEqual({});
      expect(await finish()).toBe(0);
      expect(errors).toEqual([]);
    });
  } finally {
    release.resolve(new Response("")); closing.resolve(new Response(""));
    await server.stop(true);
  }
}, 20_000);
