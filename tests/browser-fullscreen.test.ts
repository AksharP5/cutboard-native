import { expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { available, project, withBrowser } from "./fixtures/browser/client";

const page = (async () => {
  const build = await Bun.build({ entrypoints: [join(project, "browser/page.ts")], target: "browser" });
  if (!build.success || build.outputs.length !== 1) throw new Error(build.logs.join("\n"));
  const script = (await build.outputs[0]!.text()).replaceAll("</script", "<\\/script");
  return (await Bun.file(join(project, "assets/browser-page.html")).text()).replace(/<script>[\s\S]*<\/script>/, `<script>${script}</script>`);
})();
const rectSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const stateSchema = z.object({ fullscreen: z.string().nullable(), time: z.number(), paused: z.boolean(), muted: z.literal(true), trusted: z.boolean(), error: z.string().optional(), origin: z.literal("null") });

async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Browser did not reach the expected fullscreen state: ${JSON.stringify(await read())}`);
}

function sourceStore(html: string) {
  return new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "done", type: "iframe", x: 40, y: 60, width: 320, height: 220, customData: { generationData: { status: "done", html } } },
    { id: "pending", type: "iframe", x: 390, y: 60, width: 180, height: 220, customData: { generationData: { status: "pending" } } },
  ] }));
}

test.skipIf(!available)("source iframe fullscreen uses the real DOM, rejects inactive or pending targets, and restores geometry without changing the helper window", () => withBrowser(async host => {
  const store = sourceStore("<!doctype html><body style='margin:0;background:#05a'>Done</body>");
  await store.execute("set_viewport", { width: 640, height: 400 });
  const before = await store.snapshot();
  const plans = before.ui!.embeds;
  await host.call("load", { html: await page, width: 640, height: 400, dpr: 1, generation: 1 });
  await host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans)},'pending')` });
  await host.frame();
  await expect(host.call("fullscreen", { id: "pending", enabled: true })).rejects.toMatchObject({ code: "FULLSCREEN_FAILED" });
  await expect(host.call("fullscreen", { id: "done", enabled: true })).rejects.toMatchObject({ code: "FULLSCREEN_FAILED" });
  await expect(host.call("fullscreen", { id: "done" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(host.call("fullscreen", { id: "done", enabled: true, script: "0" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans.map(plan => ({ ...plan, locked: true })))},'done')` });
  await expect(host.call("fullscreen", { id: "done", enabled: true })).rejects.toMatchObject({ code: "FULLSCREEN_FAILED" });
  await host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans)},'done')` });
  const rect = async () => rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }));
  const ordinary = await rect();
  const states = () => host.events.filter(event => event.event === "fullscreen").map(event => event.id);
  expect(await host.call("fullscreen", { id: "done", enabled: true })).toEqual({ fullscreenId: "done" });
  expect(await rect()).toEqual({ x: 0, y: 0, width: 640, height: 400 });
  await waitFor(async () => states(), value => value.length === 1);
  expect(states()).toEqual(["done"]);
  expect(await host.call("fullscreen", { id: "done", enabled: true })).toEqual({ fullscreenId: "done" });
  await expect(host.call("fullscreen", { id: "pending", enabled: false })).rejects.toMatchObject({ code: "FULLSCREEN_FAILED" });
  expect(await host.call("fullscreen", { id: "done", enabled: false })).toEqual({ fullscreenId: null });
  expect(await rect()).toEqual(ordinary);
  expect(states()).toEqual(["done", null]);
  expect(await host.nativeWindows()).toContainEqual({ width: 640, height: 400, overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  expect(await store.snapshot()).toEqual(before);

  // A new root cancels old reconciliations. Its identity must not outlive load.
  expect(await host.call("fullscreen", { id: "done", enabled: true })).toEqual({ fullscreenId: "done" });
  await host.call("load", { html: await page, width: 640, height: 400, dpr: 1, generation: 2 });
  await waitFor(async () => states(), value => value.at(-1) === null);
  expect(await host.call("evaluate", { script: "window.cutboardEmbeds.fullscreenId()" })).toBeNull();
  await Bun.sleep(80);
  expect(states()).toEqual(["done", null, "done", null]);
  await host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans)},'done')` });
  expect(await host.call("fullscreen", { id: "done", enabled: true })).toEqual({ fullscreenId: "done" });
  // EOF while fullscreen must tear down only this helper and its descendants.
  expect(await host.finish()).toBe(0);
  expect(host.errors).toEqual([]);
}), 20_000);

test.skipIf(!available)("opaque content can fullscreen its body and muted video with trusted input, continuing playback through resize and Escape", async () => {
  const video = Buffer.from(await Bun.file(join(import.meta.dir, "fixtures/browser/silent.webm")).arrayBuffer()).toString("base64");
  const child = `<!doctype html><style>body{margin:0;background:#05a}button{position:absolute;left:20px;width:180px;height:40px}#body{top:20px}#movie{top:70px}video{position:absolute;left:20px;top:120px;width:140px;height:90px}</style><button id="body">Body fullscreen</button><button id="movie">Video fullscreen</button><video id="v" muted playsinline loop src="data:video/webm;base64,${video}"></video><script>
let trusted=false;function report(){parent.postMessage({fixture:'fullscreen',fullscreen:document.fullscreenElement?.tagName??null,time:v.currentTime,paused:v.paused,muted:v.muted,trusted,error:window.failure},'*')}
document.getElementById("body").onclick=async event=>{trusted=event.isTrusted;await document.body.requestFullscreen();report()};movie.onclick=async event=>{trusted=event.isTrusted;try{await v.play();await v.requestFullscreen()}catch(error){window.failure=String(error)}report()};
document.addEventListener('fullscreenchange',report);setInterval(report,100);parent.postMessage({event:'fullscreen',id:'forged-child-id'},'*');report();</script>`;
  const store = sourceStore(child);
  await store.execute("set_viewport", { width: 640, height: 400 });
  const before = await store.snapshot();
  await withBrowser(async host => {
    await host.call("load", { html: await page, width: 640, height: 400, dpr: 1, generation: 1 });
    await host.call("evaluate", { script: `window.latest=null;addEventListener('message',event=>{if(event.data?.fixture==='fullscreen'&&event.source===document.querySelector('[data-id=done] iframe').contentWindow)window.latest={...event.data,origin:event.origin}});window.cutboardEmbeds.update(${JSON.stringify(before.ui!.embeds)},'done')` });
    const state = async () => stateSchema.parse(await host.call("evaluate", { script: "window.latest" }));
    await waitFor(async () => host.call("evaluate", { script: "window.latest!==null" }), Boolean);
    await host.frame();
    const original = rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }));
    const states = () => host.events.filter(event => event.event === "fullscreen").map(event => event.id);
    expect(states()).toEqual([]);
    const click = async (y: number) => {
      await host.call("pointer", { phase: "down", x: original.x + 90, y: original.y + y });
      await host.call("pointer", { phase: "up", x: original.x + 90, y: original.y + y });
    };
    const escape = async () => {
      await host.call("key", { phase: "down", key: "Escape" });
      await host.call("key", { phase: "up", key: "Escape" });
      await waitFor(state, value => value.fullscreen === null);
      await waitFor(async () => states(), value => value.at(-1) === null);
    };
    await host.call("focus", { focused: true });
    await click(40);
    expect(await waitFor(state, value => value.fullscreen === "BODY")).toMatchObject({ trusted: true, origin: "null" });
    await waitFor(async () => states(), value => value.at(-1) === "done");
    await escape();
    await click(90);
    // JavaScript inspection itself consumes WebKit activation. Wait for the
    // native transition before querying an asynchronous play()+fullscreen click.
    await waitFor(async () => states(), value => value.at(-1) === "done");
    const playing = await waitFor(state, value => value.fullscreen === "VIDEO" && value.time > 0.1);
    expect(playing).toMatchObject({ trusted: true, paused: false, muted: true });
    await waitFor(state, value => value.time > playing.time + 0.3 && value.fullscreen === "VIDEO");
    await host.call("resize", { width: 800, height: 500, dpr: 1, generation: 2 });
    await host.frame(value => value.generation === 2 && value.width === 800 && value.height === 500);
    const resized = await state();
    await waitFor(state, value => value.time > resized.time + 0.3 && value.fullscreen === "VIDEO");
    expect(await host.call("evaluate", { script: "window.cutboardEmbeds.fullscreenId()" })).toBe("done");
    expect(await host.nativeWindows()).toContainEqual({ width: 800, height: 500, overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
    await escape();
    expect(rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }))).toEqual(original);
    expect(states()).toEqual(["done", null, "done", null]);
    expect(await store.snapshot()).toEqual(before);
    expect(host.errors).toEqual([]);
    expect(await host.finish()).toBe(0);
  });
}, 20_000);

test.skipIf(!available)("trusted VIDEO fullscreen distinguishes normal entry from WebKitGTK's nested fullscreen limitation and restores the iframe", async () => {
  const video = Buffer.from(await Bun.file(join(import.meta.dir, "fixtures/browser/silent.webm")).arrayBuffer()).toString("base64");
  const child = `<!doctype html><style>body{margin:0;background:#05a}button{position:absolute;left:20px;top:20px;width:180px;height:40px}video{position:absolute;left:20px;top:90px;width:140px;height:90px}</style><button id="movie">Video fullscreen</button><video id="v" muted playsinline loop preload="auto" src="data:video/webm;base64,${video}"></video><script>
const records=[];function report(phase,error){records.push({phase,error:error?String(error):null,active:navigator.userActivation.isActive,fullscreen:document.fullscreenElement?.tagName??null,time:v.currentTime,readyState:v.readyState});parent.postMessage({fixture:'nested-fullscreen',records},'*')}
movie.onclick=async event=>{report('click:'+event.isTrusted);try{await v.play();report('played');await v.requestFullscreen();report('entered')}catch(error){document.body.style.background='#ff0000';report('failed',error)}};
document.addEventListener('fullscreenchange',()=>report('change'));v.onloadeddata=()=>report('ready');report('loaded');</script>`;
  const recordSchema = z.array(z.object({ phase: z.string(), error: z.string().nullable(), active: z.boolean(), fullscreen: z.string().nullable(), time: z.number(), readyState: z.number() }));
  for (const outerFullscreen of [false, true]) {
    const store = sourceStore(child);
    await store.execute("set_viewport", { width: 640, height: 400 });
    const plans = (await store.snapshot()).ui!.embeds;
    await withBrowser(async host => {
      await host.call("load", { html: await page, width: 640, height: 400, dpr: 1, generation: 1 });
      await host.call("evaluate", { script: `window.records=[];addEventListener('message',event=>{if(event.data?.fixture==='nested-fullscreen'&&event.source===document.querySelector('[data-id=done] iframe').contentWindow)window.records=event.data.records});window.cutboardEmbeds.update(${JSON.stringify(plans)},'done')` });
      const records = async () => recordSchema.parse(await host.call("evaluate", { script: "window.records" }));
      await waitFor(records, values => values.some(value => value.readyState >= 2));
      const ordinary = rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }));
      if (outerFullscreen) expect(await host.call("fullscreen", { id: "done", enabled: true })).toEqual({ fullscreenId: "done" });
      await host.call("focus", { focused: true });
      const rect = rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }));
      const sequence = host.latest()?.sequence ?? 0;
      await host.call("pointer", { phase: "down", x: rect.x + 80, y: rect.y + 40 });
      await host.call("pointer", { phase: "up", x: rect.x + 80, y: rect.y + 40 });
      // The top-left pixel becomes opaque black on VIDEO fullscreen, or red on
      // a rejected request. Observe native frames without consuming activation.
      await host.frame(value => value.sequence > sequence && (value.pixels.subarray(0, 4).equals(Buffer.from([0, 0, 0, 255])) || value.pixels.subarray(0, 4).equals(Buffer.from([0, 0, 255, 255]))));
      const result = await records();
      expect(result.find(value => value.phase === "click:true")?.active).toBe(true);
      expect(result.find(value => value.phase === "played")?.active).toBe(true);
      const outcome = result.at(-1);
      if (!outerFullscreen || outcome?.error === null) {
        expect(outcome?.error, JSON.stringify(result)).toBeNull();
        expect(outcome?.fullscreen, JSON.stringify(result)).toBe("VIDEO");
      } else {
        // GTK's PageClientImpl rejects a second platform enter while fullscreen.
        // An unchanged root iframe alone does not establish child VIDEO success.
        expect(outcome?.phase).toBe("failed");
        expect(outcome?.error).toStartWith("InvalidStateError:");
        expect(outcome?.fullscreen).toBeNull();
      }
      expect(await host.call("evaluate", { script: "window.cutboardEmbeds.fullscreenId()" })).toBe("done");
      await host.call("key", { phase: "down", key: "Escape" });
      await host.call("key", { phase: "up", key: "Escape" });
      await waitFor(() => host.call("evaluate", { script: "window.cutboardEmbeds.fullscreenId()" }), value => value === null);
      expect(rectSchema.parse(await host.call("evaluate", { script: "document.querySelector('[data-id=done] iframe').getBoundingClientRect().toJSON()" }))).toEqual(ordinary);
      expect(host.errors).toEqual([]);
      expect(await host.finish()).toBe(0);
    });
  }
}, 20_000);
