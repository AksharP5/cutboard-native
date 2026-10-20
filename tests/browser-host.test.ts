import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { available, project, withBrowser } from "./fixtures/browser/client";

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
  const trace = (stage: string) => { if (Bun.env.CUTBOARD_BROWSER_TEST_TRACE) console.error(`browser-cap ${stage}`); };
  const diagnosticDirectory = Bun.env.CUTBOARD_BROWSER_TEST_TRACE ? await mkdtemp(join(tmpdir(), "cutboard-browser-queue-")) : null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  if (diagnosticDirectory) {
    await writeFile(join(diagnosticDirectory, "sitecustomize.py"), `import faulthandler,json,os,sys,threading,time
log=open(os.path.join(os.path.dirname(__file__),'python.log'),'w')
def watchdog():
 for sample in range(6):
  time.sleep(3)
  frame=sys._current_frames().get(threading.main_thread().ident)
  host=None
  while frame is not None:
   if frame.f_code.co_filename.endswith('/browser/host.py'):
    candidate=frame.f_locals.get('host',frame.f_locals.get('self'))
    if candidate is not None and hasattr(candidate,'processing'):
     host=candidate
     break
   frame=frame.f_back
  payload={'watchdog':sample,'hostAvailable':host is not None}
  if host is not None:
   pending=host.pending_load
   payload.update(processing=host.processing,processingId=host.processing_id,queued=[request.get('id') for request in list(host.requests)],pendingLoad=pending.request_id if pending else None,pendingCommitted=pending.committed if pending else None,serial=host.serial,loadSerial=host.load_serial,outstanding=host.outstanding,snapshotPending=host.snapshot_pending,committed=host.committed)
  print(json.dumps(payload),file=log,flush=True)
  faulthandler.dump_traceback(file=log,all_threads=True)
  print(json.dumps(payload),file=sys.stderr,flush=True)
threading.Thread(target=watchdog,daemon=True).start()
remaining=256
def trace(frame,event,arg):
 global remaining
 if not frame.f_code.co_filename.endswith('/browser/host.py') or frame.f_code.co_name not in ('accept','request','complete','load_changed'):
  return None
 if event not in ('call','return') or remaining<=0:
  return trace
 state=frame.f_locals.get('self')
 if state is None:
  return trace
 request=frame.f_locals.get('request')
 request=request if isinstance(request,dict) else {}
 viewport=getattr(state,'viewport',None)
 if getattr(viewport,'generation',0)<3 and frame.f_code.co_name!='load_changed' and request.get('method')!='load':
  return trace
 pending=getattr(state,'pending_load',None)
 payload={'trace':frame.f_code.co_name,'event':event,'id':request.get('id'),'method':request.get('method'),'processing':state.processing,'processingId':state.processing_id,'queued':len(state.requests),'generation':getattr(viewport,'generation',None),'pendingLoad':pending.request_id if pending else None,'loadEvent':str(frame.f_locals.get('event',''))}
 line=json.dumps(payload)
 print(line,file=log,flush=True)
 print(line,file=sys.stderr,flush=True)
 remaining-=1
 return trace
if os.environ.get('CUTBOARD_BROWSER_QUEUE_STATE_ONLY')!='1':
 sys.settrace(trace)
`);
  }
  function heldScript() {
    const requested = Promise.withResolvers<void>();
    const bodies = new Set<ReadableStreamDefaultController<Uint8Array>>();
    let released = false;
    return {
      requested: requested.promise,
      response() {
        requested.resolve();
        let body: ReadableStreamDefaultController<Uint8Array>;
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
            controller.enqueue(new TextEncoder().encode("/* held by fixture */\n"));
            if (released) controller.close();
            else bodies.add(controller);
          },
          cancel() { bodies.delete(body); },
        }), { headers: { "content-type": "text/javascript", "cache-control": "no-store" } });
      },
      release() {
        released = true;
        for (const body of bodies) body.close();
        bodies.clear();
      },
    };
  }
  const release = heldScript(), closing = heldScript();
  // Only the fixture releases these bodies; Bun's default idle reset would retry
  // them: https://bun.sh/docs/runtime/http/server#idletimeout
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    trace(`http ${path}`);
    if (path === "/release.js") return release.response();
    if (path === "/close.js") return closing.response();
    return new Response("", { status: 404 });
  } });
  try {
    await withBrowser(async ({ call, frame, autoAck, write, errors, finish, diagnostics }) => {
      trace("ready");
      autoAck(false);
      await call("load", { html: "<!doctype html><body>Initial page</body>", width: 320, height: 240, dpr: 1, generation: 1 });
      const held = await frame();
      trace("held frame");
      const stalled = call("load", { html: `<!doctype html><script>window.executed=[]</script><script src="http://127.0.0.1:${server.port}/release.js"></script>`, width: 320, height: 240, dpr: 1, generation: 2 });
      await Promise.race([release.requested, stalled.then(() => { throw new Error("Blocked load completed without requesting release.js"); })]);
      trace("release requested");
      let completed = 0;
      const queued = Array.from({ length: 63 }, (_, index) => call("evaluate", { script: `window.executed.push(${index})` }).then(value => { completed++; return value; }));
      // Bun 1.4.1 promise matchers pump the I/O loop synchronously (bun#33261).
      // Settle I/O first so matching cannot lose a subprocess readiness event.
      const firstOverflow = await call("evaluate", { script: "window.executed.push('rejected')" }).catch((error: unknown) => error);
      expect(firstOverflow).toMatchObject({ code: "BUSY" });
      trace("first busy");
      expect(completed).toBe(0);
      await call("frame_ack", { sequence: held.sequence });
      trace("frame acknowledged");
      expect(completed).toBe(0);
      release.release();
      expect(await stalled).toEqual({ generation: 2 });
      trace("released load");
      expect(await Promise.all(queued)).toEqual(Array.from({ length: 63 }, (_, index) => index + 1));
      expect(await call("evaluate", { script: "window.executed" })).toEqual(Array.from({ length: 63 }, (_, index) => index));
      trace("queue drained");

      const closingLoad = call("load", { html: `<!doctype html><script src="http://127.0.0.1:${server.port}/close.js"></script>`, width: 320, height: 240, dpr: 1, generation: 3 });
      const cancelledLoad = closingLoad.catch((error: unknown) => error);
      await Promise.race([closing.requested, closingLoad.then(() => { throw new Error("Blocked load completed without requesting close.js"); })]);
      trace("close requested");
      if (diagnosticDirectory) watchdog = setTimeout(() => console.error(`browser-cap stalled ${diagnostics()} pythonTrace=${diagnosticDirectory}/python.log`), 3000);
      for (let index = 0; index < 63; index++) write(JSON.stringify({ id: `closing-queued-${index}`, method: "evaluate", params: { script: "0" } }));
      const closingOverflow = await call("evaluate", { script: "0" }).catch((error: unknown) => error);
      expect(closingOverflow).toMatchObject({ code: "BUSY" });
      clearTimeout(watchdog);
      trace("second busy");
      expect(await call("close")).toEqual({});
      trace("close acknowledged");
      expect(await cancelledLoad).toMatchObject({ code: "BROWSER_CLOSED" });
      trace("pending load cancelled");
      expect(await finish()).toBe(0);
      trace("finished");
      expect(errors).toEqual([]);
    }, diagnosticDirectory ? { env: { PYTHONPATH: diagnosticDirectory + (Bun.env.PYTHONPATH ? `:${Bun.env.PYTHONPATH}` : ""), CUTBOARD_BROWSER_QUEUE_DIAGNOSTICS: "1" } } : {});
  } catch (error) {
    if (diagnosticDirectory) console.error("browser-cap Python trace", (await Bun.file(join(diagnosticDirectory, "python.log")).text().catch(reason => String(reason))).slice(-16_384));
    throw error;
  } finally {
    clearTimeout(watchdog);
    trace("server stopping");
    release.release(); closing.release();
    await server.stop(true);
    trace("server stopped");
    if (diagnosticDirectory) await rm(diagnosticDirectory, { recursive: true, force: true });
  }
}, 20_000);
