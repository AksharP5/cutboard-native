import { expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import type { UpdatePlan } from "../browser/page";
import { DocumentStore } from "../engine/document";
import { layoutEmbeds } from "../engine/embed-layout";
import { parseDocument } from "../engine/files";
import { getDefaultAppState, newIframeElement } from "../engine/upstream";
import { available, project, withBrowser } from "./fixtures/browser/client";

async function waitFor<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (ready(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Embed state did not settle: ${JSON.stringify(await read())}`);
}

function plan(html: string, x = 20) {
  return layoutEmbeds([{ ...newIframeElement({ type: "iframe", x, y: 20, width: 320, height: 180,
    customData: { generationData: { status: "done", html } } }), id: "page" }], {
    ...getDefaultAppState(), width: 600, height: 300, offsetLeft: 0, offsetTop: 0,
  })[0]!;
}

const child = (version: number) => `<!doctype html><style>body{margin:0}input{position:absolute;left:10px;top:10px;width:240px;height:36px}</style><input id=entry><script>
const report=phase=>parent.postMessage({fixture:'compact',phase,version:${version},value:entry.value},'*');
entry.oninput=()=>report('input');addEventListener('message',event=>{if(event.data==='report')report('report')});report('ready');
</script>`;

test.skipIf(!available)("compact embed layout updates retain edited pages and initialize content at visibility and lifetime boundaries", () => withBrowser(async host => {
  await host.call("load", { html: await Bun.file(join(project, "assets/browser-page.html")).text(), width: 600, height: 300, dpr: 1, generation: 1 });
  await host.call("evaluate", { script: "window.records=[];addEventListener('message',event=>{if(event.data?.fixture==='compact')records.push(event.data)});null" });
  const update = (plans: UpdatePlan[], active: string | null = "page") => host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(plans)},${JSON.stringify(active)})` });
  const records = async () => z.array(z.object({ phase: z.enum(["ready", "input", "report"]), version: z.number(), value: z.string() })).parse(await host.call("evaluate", { script: "window.records" }));
  const loaded = (count: number) => waitFor(records, records => records.filter(record => record.phase === "ready").length === count);
  const hidden = plan(child(1), 10_000), visible = plan(child(1));
  const { resolution: _, ...layout } = visible;
  expect(await update([hidden], null)).toEqual({ mountedIds: [], activeId: null });
  expect(await update([{ ...layout, x: 10_010, visible: false }], null)).toEqual({ mountedIds: [], activeId: null });
  await expect(update([layout])).rejects.toThrow("New visible embed has no content");
  expect(await host.call("evaluate", { script: "document.querySelectorAll('iframe').length" })).toBe(0);
  await update([visible]); await loaded(1);
  await host.call("evaluate", { script: "window.savedFrame=document.querySelector('iframe');null" });
  await host.call("focus", { focused: true });
  for (const phase of ["move", "down", "up"]) await host.call("pointer", { phase, x: visible.x + 50, y: visible.y + 30 });
  await host.call("ime", { action: "commit", text: "Retained input" });
  await waitFor(records, records => records.at(-1)?.value === "Retained input");
  const moved = { ...layout, x: layout.x + 7, y: layout.y + 11, opacity: .5 };
  await update([moved]);
  expect(await host.call("evaluate", { script: "({same:savedFrame===document.querySelector('iframe'),focused:document.activeElement===savedFrame,transform:document.querySelector('.embed').style.transform,opacity:document.querySelector('.embed').style.opacity,pointer:document.querySelector('.inner').style.pointerEvents})" })).toEqual({
    same: true, focused: true, transform: `translate(${moved.x}px, ${moved.y}px) scale(1)`, opacity: "0.5", pointer: "auto",
  });
  await update([{ ...moved, locked: true }]);
  expect(await host.call("evaluate", { script: "({focused:document.activeElement===savedFrame,pointer:document.querySelector('.inner').style.pointerEvents})" })).toEqual({ focused: false, pointer: "none" });
  await update([{ ...moved, visible: false }], null);
  await update([{ ...visible, ...moved }]);
  await host.call("evaluate", { script: "savedFrame.contentWindow.postMessage('report','*');null" });
  expect((await waitFor(records, records => records.at(-1)?.phase === "report")).at(-1)?.value).toBe("Retained input");
  expect((await records()).filter(record => record.phase === "ready")).toHaveLength(1);
  await update([plan(child(2))]);
  expect((await loaded(2)).at(-1)).toMatchObject({ phase: "ready", version: 2, value: "" });
  expect(await update([], null)).toEqual({ mountedIds: [], activeId: null });
  await update([plan(child(2))]);
  expect((await loaded(3)).at(-1)).toMatchObject({ phase: "ready", version: 2, value: "" });
  expect(await host.call("evaluate", { script: "savedFrame!==document.querySelector('iframe')" })).toBe(true);
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("compact updates retain queued source generation streams before iframe load and deliver later sequences without reload", async () => {
  const requested = Promise.withResolvers<void>(), response = Promise.withResolvers<Response>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { requested.resolve(); return response.promise; } });
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "frame", type: "magicframe", x: -340, y: 20, width: 320, height: 220 },
    { id: "shape", type: "rectangle", x: -300, y: 40, width: 40, height: 30, frameId: "frame" },
  ] }));
  try {
    const owner = { clientId: "provider" };
    await store.execute("set_viewport", { width: 400, height: 300 });
    const context = await store.execute("generation_begin", { frameId: "frame" }, owner) as { jobId: string };
    const partial = "<!doctype html><html><body><div>First</div><script>parent.postMessage('stream-one','*')</script>";
    await store.execute("generation_partial", { jobId: context.jobId, html: partial }, owner);
    const current = async () => {
      const [plan] = (await store.snapshot()).ui!.embeds;
      if (!plan || plan.resolution.content.type !== "document") throw new Error("Expected source generation shell");
      const shell = plan.resolution.content.html.replace("<script>", `<script src="http://127.0.0.1:${server.port}/hold"></script><script>`);
      if (shell === plan.resolution.content.html) throw new Error("Source generation shell has no script");
      return { ...plan, resolution: { ...plan.resolution, content: { type: "document" as const, html: shell } } };
    };
    await withBrowser(async host => {
      await host.call("load", { html: await Bun.file(join(project, "assets/browser-page.html")).text(), width: 400, height: 300, dpr: 1, generation: 1 });
      await host.call("evaluate", { script: "window.records=[];window.loads=0;document.addEventListener('load',event=>{if(event.target instanceof HTMLIFrameElement)loads++},true);addEventListener('message',event=>{if(typeof event.data==='string'&&event.data.startsWith('stream-'))records.push(event.data)});null" });
      const update = (plan: UpdatePlan) => host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify([plan])},null)` });
      await update(await current()); await requested.promise;
      await host.call("evaluate", { script: "window.savedFrame=document.querySelector('iframe');window.savedBadge=document.querySelector('.generation-overlay svg');null" });
      const pendingLoads = z.number().parse(await host.call("evaluate", { script: "window.loads" }));
      const { resolution: _, ...layout } = await current();
      await update({ ...layout, x: layout.x + 5 });
      expect(await host.call("evaluate", { script: "window.loads" })).toBe(pendingLoads);
      response.resolve(new Response("", { headers: { "content-type": "text/javascript" } }));
      const records = async () => z.array(z.string()).parse(await host.call("evaluate", { script: "window.records" }));
      expect(await waitFor(records, records => records.includes("stream-one"))).toEqual(["stream-one"]);
      await store.execute("generation_partial", { jobId: context.jobId, html: partial + "<div>Second</div><script>parent.postMessage('stream-two','*')</script>" }, owner);
      await update(await current());
      expect(await waitFor(records, records => records.includes("stream-two"))).toEqual(["stream-one", "stream-two"]);
      await update({ ...layout, x: layout.x + 10 });
      expect(await host.call("evaluate", { script: "({same:savedFrame===document.querySelector('iframe'),badge:savedBadge===document.querySelector('.generation-overlay svg'),pending:!document.querySelector('.generation-overlay').hidden,pointer:document.querySelector('.inner').style.pointerEvents,loads,records})" })).toEqual({
        same: true, badge: true, pending: true, pointer: "none", loads: pendingLoads + 1, records: ["stream-one", "stream-two"],
      });
      expect(host.errors).toEqual([]);
      expect(await host.finish()).toBe(0);
    });
  } finally { response.resolve(new Response("")); store.dispose(); await server.stop(true); }
}, 15_000);
