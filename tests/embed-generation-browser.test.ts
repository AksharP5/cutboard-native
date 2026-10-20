import { expect, test } from "bun:test";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { available, project, withBrowser } from "./fixtures/browser/client";

test.skipIf(!available)("source generation pages retain streaming DOM and display their source overlay while pending input stays disabled", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "pending", type: "iframe", x: 20, y: 20, width: 320, height: 220, customData: { generationData: { status: "pending" } } },
    { id: "error", type: "iframe", x: 380, y: 20, width: 320, height: 220, customData: { generationData: { status: "error", code: "ERR_PROVIDER", message: "Local provider unavailable" } } },
  ] }));
  await store.execute("set_viewport", { width: 760, height: 300 });
  const state = await store.snapshot();
  if (!state.ui) throw new Error("Expected source generation plans");
  const plans = state.ui.embeds;
  const html = await Bun.file(join(project, "assets/browser-page.html")).text();
  await withBrowser(async ({ call, frame, finish }) => {
    await call("load", { html, width: 760, height: 300, dpr: 1, generation: 1 });
    await call("evaluate", { script: "window.loadedFrames=[];document.addEventListener('load',event=>{if(event.target instanceof HTMLIFrameElement)window.loadedFrames.push(event.target.closest('.embed').dataset.id)},true);null" });
    expect(await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans)},'pending')` })).toMatchObject({ mountedIds: ["pending", "error"] });
    for (let attempt = 0; ; attempt++) {
      if (await call("evaluate", { script: "window.loadedFrames.length===2" })) break;
      if (attempt >= 100) throw new Error("Source status iframes did not load");
      await Bun.sleep(20);
    }
    expect(await call("evaluate", { script: `({text:document.querySelector('.generation-overlay').textContent.trim(),spinner:!!document.querySelector('.generation-overlay svg circle'),pointer:getComputedStyle(document.querySelector('.inner')).pointerEvents,active:window.cutboardEmbeds.activate('pending'),hit:window.cutboardEmbeds.hit(100,100)})` })).toEqual({ text: "Generating…", spinner: true, pointer: "none", active: false, hit: null });
    const partial = { type: "excalidraw:diagramToCode:partial", html: "<!doctype html><html><body style='margin:0;background:#00aa00'>Source streamed content" };
    await call("evaluate", { script: `window.savedFrame=document.querySelector('[data-id="pending"] iframe');window.savedBadge=document.querySelector('.generation-overlay svg');window.savedFrame.contentWindow.postMessage(${JSON.stringify(partial)},'*');null` });
    await frame(value => value.pixels.subarray(60 * value.stride + 60 * 4, 60 * value.stride + 60 * 4 + 4).equals(Buffer.from([0, 170, 0, 255])));
    const panned = plans.map(plan => ({ ...plan, x: plan.x + 5 }));
    await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(panned)},'error')` });
    expect(await call("evaluate", { script: `({retained:window.savedFrame===document.querySelector('[data-id="pending"] iframe'),badgeRetained:window.savedBadge===document.querySelector('.generation-overlay svg'),active:window.cutboardEmbeds.activate('error'),hit:window.cutboardEmbeds.hit(450,100)})` })).toEqual({ retained: true, badgeRetained: true, active: true, hit: "error" });
    expect(await finish()).toBe(0);
  });
}, 15_000);

test.skipIf(!available)("agent generation snapshots stream through a stable source iframe, survive late mounting, and replace it once on completion", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "frame", type: "magicframe", x: -340, y: 20, width: 320, height: 220 },
    { id: "shape", type: "rectangle", x: -300, y: 40, width: 40, height: 30, frameId: "frame" },
  ] }));
  const owner = { clientId: "provider" };
  await store.execute("set_viewport", { width: 400, height: 300 });
  const context = await store.execute("generation_begin", { frameId: "frame" }, owner) as { jobId: string; iframe: { id: string } };
  const partial = "<!doctype html><html><body style='margin:0;background:#00aa00'><script>parent.postMessage('stream-mounted','*')</script>Stream";
  await store.execute("generation_partial", { jobId: context.jobId, html: partial }, owner);
  const plans = async () => (await store.snapshot()).ui!.embeds;
  const html = await Bun.file(join(project, "assets/browser-page.html")).text();
  await withBrowser(async ({ call, frame, finish }) => {
    await call("load", { html, width: 400, height: 300, dpr: 1, generation: 1 });
    await call("evaluate", { script: "window.streamMounts=0;addEventListener('message',event=>{if(event.data==='stream-mounted')window.streamMounts++});null" });
    // The stream predates browser mounting and must be delivered after the shell has loaded.
    await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(await plans())},null)` });
    await frame(value => value.pixels.subarray(60 * value.stride + 60 * 4, 60 * value.stride + 60 * 4 + 4).equals(Buffer.from([0, 170, 0, 255])));
    expect(await call("evaluate", { script: "window.streamMounts" })).toBe(1);
    await call("evaluate", { script: "window.savedFrame=document.querySelector('iframe');null" });
    await store.execute("generation_partial", { jobId: context.jobId, html: partial + "<style>body{background:#2244dd!important}</style> second" }, owner);
    await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(await plans())},null)` });
    await frame(value => value.pixels.subarray(60 * value.stride + 60 * 4, 60 * value.stride + 60 * 4 + 4).equals(Buffer.from([221, 68, 34, 255])));
    await store.execute("set_viewport", { scrollX: 5 });
    await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(await plans())},null)` });
    expect(await call("evaluate", { script: "({mounts:window.streamMounts,same:window.savedFrame===document.querySelector('iframe'),pending:!document.querySelector('.generation-overlay').hidden})" })).toEqual({ mounts: 1, same: true, pending: true });
    await store.execute("generation_finish", { jobId: context.jobId, result: { status: "done", html: "<!DOCTYPE html><html><body style='margin:0;background:#dd6600'>Done</body></html>" } }, owner);
    await call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(await plans())},null)` });
    await frame(value => value.pixels.subarray(60 * value.stride + 60 * 4, 60 * value.stride + 60 * 4 + 4).equals(Buffer.from([0, 102, 221, 255])));
    expect(await call("evaluate", { script: "({mounts:window.streamMounts,same:window.savedFrame===document.querySelector('iframe'),pending:!document.querySelector('.generation-overlay').hidden})" })).toEqual({ mounts: 1, same: true, pending: false });
    expect(await finish()).toBe(0);
  });
}, 15_000);
