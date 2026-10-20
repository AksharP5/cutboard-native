import { expect, test } from "bun:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createServer } from "node:net";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser, type Frame } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const targetSchema = z.object({ popupId: z.uuid().nullable(), presentationSerial: z.number().int().nonnegative(), navigationSerial: z.number().int().nonnegative(), generation: z.number().int().nonnegative() }).strict();
const popupSchema = z.object({ id: z.uuid(), sourcePopupId: z.uuid().nullable(), title: z.string(), uri: z.string(), ready: z.boolean(), navigationSerial: z.number().int().nonnegative() }).strict();
const noticeSchema = z.object({ popupId: z.uuid().nullable(), code: z.string(), message: z.string() }).strict();
const listSchema = z.object({ popups: z.array(popupSchema).max(8), selectedPopupId: z.uuid().nullable(), target: targetSchema, lastNotice: noticeSchema.nullable() }).strict();
const dialogsSchema = z.object({ dialogs: z.array(z.object({ id: z.uuid(), popupId: z.uuid().nullable(), type: z.string(), message: z.string() }).passthrough()) });

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) { const value = await read(); if (matches(value)) return value; await Bun.sleep(20); }
  throw new Error(`Popup state did not arrive: ${JSON.stringify(await read())}`);
}
const list = async (browser: Browser) => listSchema.parse(await browser.call("popup_list"));
async function click(browser: Browser, x: number, y: number, popupId?: string) {
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { phase, x, y, ...(popupId ? { popupId } : {}) });
}
async function key(browser: Browser, popupId: string | undefined, key: string, ctrl = false) {
  for (const phase of ["down", "up"]) await browser.call("key", { phase, key, ctrl, ...(popupId ? { popupId } : {}) });
}
const records = async (browser: Browser) => z.array(z.record(z.string(), z.unknown())).parse(await browser.call("evaluate", { script: "window.records" }));
async function screenshot(browser: Browser, popupId?: string) {
  const data = z.object({ data: z.string(), width: z.number(), height: z.number() }).parse(await browser.call(popupId ? "popup_screenshot" : "screenshot", popupId ? { popupId } : {}));
  const image = await loadImage(Buffer.from(data.data, "base64"));
  const canvas = createCanvas(image.width, image.height), context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, rgba: [...context.getImageData(Math.floor(image.width * .9), Math.floor(image.height * .85), 1, 1).data] };
}
function color(frame: Frame) { const index = Math.floor(frame.height * .85) * frame.stride + Math.floor(frame.width * .9) * 4; return [...frame.pixels.subarray(index, index + 4)]; }

function popupHtml(base = "") {
  const nested = "<!doctype html><title>Nested child</title><body style='margin:0;background:#7755aa'><button style='width:150px;height:40px' onclick='window.close()'>Close child</button><script>opener.postMessage({kind:'nested-ready'},'*')</script>";
  return `<!doctype html><meta charset=utf-8><title>Owned popup</title><style>body{margin:0;background:#0088cc}button,a{position:absolute;left:10px;width:140px;height:35px}input{position:absolute;left:10px;top:60px;width:220px;height:35px}</style><button id="ask" style="top:10px">Confirm</button><button id="nested" style="top:10px;left:170px">Nested</button><input id="field" value="original"><button id="navigate" style="top:110px">Navigate</button><button id="close" style="top:110px;left:170px">Close</button><script>
function report(kind,extra={}){if(opener&&!opener.closed)opener.postMessage({kind,...extra},'*')}
ask.onclick=e=>{const accepted=confirm('popup confirm');document.body.style.background=accepted?'#22aa44':'#0088cc';onbeforeunload=e=>{e.preventDefault();e.returnValue='popup pending data'};report('confirmed',{accepted,trusted:e.isTrusted})};
field.oninput=e=>report('input',{value:field.value,trusted:e.isTrusted});
document.querySelector('#close').onclick=()=>window.close();
nested.onclick=()=>{const p=window.open('','nested-owned');p.document.write(${JSON.stringify(nested).replaceAll("</", "<\\/")});p.document.close()};
navigate.onclick=()=>{location.href=${JSON.stringify(base + "/navigated")}};
addEventListener('message',e=>{if(e.data==='ping')report('pong',{value:field.value})});report('child-ready',{hasOpener:!!opener})</script>`;
}

async function load(browser: Browser, base = "", childHtml = popupHtml(base), failureUrl = "about:blank") {
  const markup = JSON.stringify(childHtml).replaceAll("</", "<\\/");
  const source = `<!doctype html><meta charset=utf-8><style>body{margin:0}button{position:absolute;left:10px;width:180px;height:35px}</style><button id="first" style="top:10px">Open first</button><button id="second" style="top:60px">Open second</button><form action="${base}/post" method="POST" target="_blank"><input type="hidden" name="payload" value="form Ω + &amp; &lt; &gt;"><button style="top:110px">POST</button></form><button id="no" style="top:160px">No opener</button><button id="bad" style="top:210px">Failed page</button><script>
function report(kind,extra={}){parent.postMessage({kind,...extra},'*')}
function openPage(name){const p=window.open('',name);window.lastPopup=p;const same=p.opener===window;if(!p.document.getElementById('field')){p.document.write(${markup});p.document.close()}p.focus();report('opened',{name,same,returned:!!p,initial:p.location.href})}
first.onclick=()=>openPage('first-owned');second.onclick=()=>openPage('second-owned');
no.onclick=()=>report('noopener',{returned:!!window.open(${JSON.stringify(base + "/no-opener")},'_blank','noopener')});
bad.onclick=()=>window.open(${JSON.stringify(failureUrl)},'_blank');
addEventListener('message',e=>report(e.data.kind,{data:e.data,childOrigin:e.origin}));report('ready',{origin:location.origin})</script>`;
  const resolution = resolveEmbed(newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 260,
    customData: { generationData: { status: "done", html: source } } }), "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe unavailable");
  expect(resolution.attributes.sandbox).not.toContain("allow-modals");
  expect(resolution.attributes.sandbox).not.toContain("allow-same-origin");
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  await browser.call("popup_resize", { width: 320, height: 240, dpr: 1, generation: 100 });
  await browser.call("load", { html: `<!doctype html><style>body{margin:0;background:#aa2244}iframe{border:0;width:320px;height:260px}</style><iframe id="frame" sandbox="${resolution.attributes.sandbox}" allow="${resolution.attributes.allow}" srcdoc="${escaped}"></iframe><script>window.token='retained root';window.records=[];addEventListener('message',e=>records.push({...e.data,origin:e.origin}))</script>`, width: 420, height: 340, dpr: 1, generation: 1 });
  await waitFor(() => records(browser), values => values.some(value => value.kind === "ready"));
  await browser.call("focus", { focused: true });
}
async function open(browser: Browser, y = 30, count = 1) {
  await click(browser, 70, y);
  return waitFor(() => list(browser), state => state.popups.length === count && state.selectedPopupId !== null && state.popups.some(value => value.id === state.selectedPopupId && value.ready && value.title === "Owned popup"));
}

test.skipIf(!available)("source popup retains real opener, native input, pixels, independent root layout and beforeunload ownership", () => withBrowser(async browser => {
  await load(browser);
  const opened = await open(browser), id = opened.selectedPopupId!;
  const message = (await waitFor(() => records(browser), values => values.some(value => value.kind === "opened"))).find(value => value.kind === "opened");
  expect(message).toMatchObject({ same: true, returned: true, origin: "null" });
  await browser.frame(value => value.target?.popupId === id && color(value).join() === [204, 136, 0, 255].join());
  await expect(browser.call("pointer", { phase: "down", x: 10, y: 10 })).rejects.toMatchObject({ code: "POPUP_NOT_SELECTED" });
  await browser.call("ime_subscribe", { enabled: true });
  await click(browser, 100, 75, id); await key(browser, id, "a", true);
  await browser.call("ime", { popupId: id, action: "commit", text: "日本𝄞" });
  await waitFor(async () => browser.events.filter(value => value.event === "ime").at(-1), value => Boolean(value && targetSchema.parse(value.target).popupId === id && value.focused && JSON.stringify(value.surrounding).includes("日本𝄞")));
  expect((await waitFor(() => records(browser), values => values.some(value => value.kind === "input" && value.data && typeof value.data === "object" && "value" in value.data && value.data.value === "日本𝄞"))).at(-1)).toMatchObject({ data: { value: "日本𝄞", trusted: true } });
  await browser.call("pointer", { popupId: id, phase: "down", x: 70, y: 25 });
  const up = browser.call("pointer", { popupId: id, phase: "up", x: 70, y: 25 }); void up.catch(() => {});
  const dialog = (await waitFor(async () => dialogsSchema.parse(await browser.call("dialog_list")).dialogs, values => values.length === 1))[0]!;
  expect(dialog).toMatchObject({ popupId: id, type: "confirm", message: "popup confirm" });
  await browser.call("dialog_respond", { dialogId: dialog.id, accept: true }); await up;
  await browser.frame(value => value.target?.popupId === id && color(value).join() === [68, 170, 34, 255].join());
  await browser.call("resize", { width: 500, height: 360, dpr: 1, generation: 2 });
  await browser.call("evaluate", { script: "document.body.dataset.retained=window.token;true" });
  expect(await browser.call("popup_inspect", { popupId: id })).toMatchObject({ popupId: id, viewport: { width: 320, height: 240, generation: 100 }, title: "Owned popup" });
  expect(await screenshot(browser, id)).toEqual({ width: 320, height: 240, rgba: [34, 170, 68, 255] });
  await browser.call("popup_select", { popupId: null });
  await browser.frame(value => value.target?.popupId === null && value.width === 500 && value.height === 360);
  expect(await screenshot(browser)).toMatchObject({ width: 500, height: 360, rgba: [170, 34, 68, 255] });
  expect(await browser.call("evaluate", { script: "window.token" })).toBe("retained root");
  await browser.call("popup_select", { popupId: id });
  for (const accept of [false, true]) {
    expect(await browser.call("popup_close", { popupId: id })).toEqual({ requested: true, popupId: id });
    const pending = (await waitFor(async () => dialogsSchema.parse(await browser.call("dialog_list")).dialogs, values => values.length === 1))[0]!;
    expect(pending).toMatchObject({ popupId: id, type: "before_unload", message: "popup pending data" });
    await browser.call("dialog_respond", { dialogId: pending.id, accept });
    if (!accept) { expect((await list(browser)).selectedPopupId).toBe(id); expect(await screenshot(browser, id)).toMatchObject({ rgba: [34, 170, 68, 255] }); }
  }
  expect((await waitFor(() => list(browser), state => state.popups.length === 0)).selectedPopupId).toBeNull();
  await expect(browser.call("popup_inspect", { popupId: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect((await browser.nativeWindows()).every(value => value.overrideRedirect && value.opacity === 0 && !value.focused && value.inputRectangles === 0)).toBe(true);
  expect(await browser.call("audio")).toEqual({ muted: true, playingAudio: false });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 20_000);

test.skipIf(!available)("popup presentation stamps reject A-B-A and queued stale input while retired ACKs preserve the current frame", () => withBrowser(async browser => {
  await load(browser);
  const first = await open(browser), a = first.selectedPopupId!, oldTarget = first.target;
  await browser.call("popup_select", { popupId: null });
  const second = await open(browser, 80, 2), b = second.selectedPopupId!;
  expect(a).not.toBe(b);
  await browser.call("popup_select", { popupId: a });
  await expect(browser.call("ime", { popupId: a, target: oldTarget, action: "commit", text: "must not type" })).rejects.toMatchObject({ code: "STALE_VIEW" });
  await expect(browser.call("key", { popupId: b, phase: "down", key: "x" })).rejects.toMatchObject({ code: "POPUP_NOT_SELECTED" });
  const current = (await list(browser)).target;
  const evaluate = browser.call("evaluate", { script: "confirm('queue barrier')" }); void evaluate.catch(() => {});
  const dialog = (await waitFor(async () => dialogsSchema.parse(await browser.call("dialog_list")).dialogs, values => values.length === 1))[0]!;
  const queued = browser.call("ime", { popupId: a, target: current, action: "commit", text: "must not replay" }); void queued.catch(() => {});
  await browser.call("popup_select", { popupId: b });
  await browser.call("popup_select", { popupId: a });
  await browser.call("dialog_respond", { dialogId: dialog.id, accept: false });
  expect(await evaluate).toBe(false);
  await expect(queued).rejects.toMatchObject({ code: "STALE_VIEW" });
  browser.autoAck(false);
  await browser.call("popup_resize", { width: 340, height: 250, dpr: 1, generation: 101 });
  const retired = await browser.frame(value => value.target?.popupId === a && value.generation === 101);
  await browser.call("popup_select", { popupId: null });
  const held = await browser.frame(value => value.target?.popupId === null && value.sequence > retired.sequence);
  await browser.call("evaluate", { script: "document.body.style.background='#112233';null" });
  const count = browser.frameCount();
  await browser.call("frame_ack", { sequence: retired.sequence });
  await Bun.sleep(80); expect(browser.frameCount()).toBe(count);
  browser.autoAck(true);
  await browser.call("frame_ack", { sequence: held.sequence });
  await browser.frame(value => value.target?.popupId === null && value.sequence > held.sequence && color(value).join() === [51, 34, 17, 255].join());
  await expect(browser.call("frame_ack", { sequence: held.sequence + 10000 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await browser.call("popup_close", { popupId: a }); await browser.call("popup_close", { popupId: b });
  await waitFor(() => list(browser), value => value.popups.length === 0);
  await expect(browser.call("focus", { popupId: a, target: current, focused: true })).rejects.toMatchObject({ code: "STALE_VIEW" });
  await expect(browser.call("popup_inspect", { popupId: a })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 20_000);

test.skipIf(!available)("source form POST and noopener retain WebKit navigation; child failure is nonfatal and read access stays explicit", async () => {
  const requests: Array<{ method: string; body: string; origin: string | null }> = [];
  let failedConnections = 0;
  const failed = createServer(socket => { failedConnections++; socket.destroy(); });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/post") { const body = await request.text(); requests.push({ method: request.method, body, origin: request.headers.get("origin") }); return new Response("<!doctype html><title>POST preserved</title><body style=background:#7755aa>POST", { headers: { "Content-Type": "text/html" } }); }
    return new Response("<!doctype html><title>No opener</title><body style='margin:0;background:#448899'><button style='position:absolute;left:10px;top:10px;width:150px;height:40px' onclick='document.body.requestFullscreen()'>Fullscreen</button>", { headers: { "Content-Type": "text/html" } });
  } });
  try {
    await new Promise<void>((resolve, reject) => {
      failed.once("error", reject);
      failed.listen(0, "127.0.0.1", () => { failed.off("error", reject); resolve(); });
    });
    const address = failed.address();
    if (!address || typeof address === "string") throw new Error("Expected a local TCP listener");
    await withBrowser(async browser => {
    await load(browser, `http://127.0.0.1:${server.port}`, undefined, `http://127.0.0.1:${address.port}/unavailable`);
    await click(browser, 70, 130);
    const post = await waitFor(() => list(browser), value => value.popups.some(item => item.title === "POST preserved"));
    const id = post.selectedPopupId!;
    expect(requests).toEqual([{ method: "POST", body: "payload=form+%CE%A9+%2B+%26+%3C+%3E", origin: "null" }]);
    await browser.call("popup_select", { popupId: null });
    expect(await screenshot(browser, id)).toMatchObject({ rgba: [119, 85, 170, 255] });
    await click(browser, 70, 180);
    const no = await waitFor(() => list(browser), value => value.popups.length === 2 && value.popups.some(item => item.title === "No opener"));
    expect((await waitFor(() => records(browser), values => values.some(value => value.kind === "noopener"))).find(value => value.kind === "noopener")).toMatchObject({ returned: false, origin: "null" });
    const noId = no.selectedPopupId!;
    await browser.call("popup_select", { popupId: null });
    await click(browser, 70, 230);
    await waitFor(async () => browser.events.filter(value => value.event === "popup_error"), values => values.some(value => value.error && typeof value.error === "object" && "code" in value.error && value.error.code === "POPUP_LOAD_FAILED"));
    expect(failedConnections).toBeGreaterThan(0);
    expect((await list(browser)).lastNotice).toMatchObject({ code: "POPUP_LOAD_FAILED" });
    expect(await browser.call("popup_inspect", { popupId: id })).toMatchObject({ title: "POST preserved" });
    expect(await browser.call("popup_inspect", { popupId: noId })).toMatchObject({ title: "No opener" });
    await browser.call("popup_select", { popupId: null });
    const opened = await open(browser, 30, 4), navigatedId = opened.selectedPopupId!, oldTarget = opened.target;
    await click(browser, 70, 125, navigatedId);
    await waitFor(() => list(browser), value => value.popups.some(item => item.id === navigatedId && item.uri.endsWith("/navigated") && item.navigationSerial > oldTarget.navigationSerial));
    await expect(browser.call("ime", { popupId: navigatedId, target: oldTarget, action: "commit", text: "must not cross navigation" })).rejects.toMatchObject({ code: "STALE_VIEW" });
    await waitFor(() => browser.call("popup_inspect", { popupId: navigatedId }), value => Boolean(value && typeof value === "object" && "title" in value && value.title === "No opener"));
    await click(browser, 70, 25, navigatedId);
    await waitFor(async () => browser.events.filter(value => value.event === "popup_error"), values => values.some(value => value.error && typeof value.error === "object" && "code" in value.error && value.error.code === "POPUP_FULLSCREEN_UNSUPPORTED"));
    expect((await list(browser)).lastNotice).toMatchObject({ popupId: navigatedId, code: "POPUP_FULLSCREEN_UNSUPPORTED" });
    await browser.call("popup_close", { popupId: navigatedId });
    await waitFor(() => list(browser), value => !value.popups.some(item => item.id === navigatedId));
    expect((await list(browser)).lastNotice).toMatchObject({ popupId: navigatedId, code: "POPUP_FULLSCREEN_UNSUPPORTED" });
    expect(await browser.call("popup_inspect", { popupId: id })).toMatchObject({ title: "POST preserved" });
    expect(browser.errors).toEqual([]);
    expect(await browser.finish()).toBe(0);
    });
  } finally {
    await Promise.all([server.stop(true), failed.listening ? new Promise<void>((resolve, reject) => failed.close(error => error ? reject(error) : resolve())) : Promise.resolve()]);
  }
}, 20_000);

test.skipIf(!available)("named reuse and nested window.close preserve real related pages and return presentation to their source", () => withBrowser(async browser => {
  await load(browser);
  const first = await open(browser), id = first.selectedPopupId!;
  await click(browser, 100, 75, id); await key(browser, id, "a", true);
  await browser.call("ime", { popupId: id, action: "commit", text: "kept" });
  await browser.call("popup_select", { popupId: null });
  await click(browser, 70, 30);
  const reused = await waitFor(() => list(browser), value => value.selectedPopupId === id);
  expect(reused.popups).toHaveLength(1);
  expect(reused.popups[0]?.sourcePopupId).toBeNull();
  expect(await browser.call("popup_inspect", { popupId: id })).toMatchObject({ title: "Owned popup" });
  await click(browser, 220, 25, id);
  const nested = await waitFor(() => list(browser), value => value.popups.length === 2 && value.popups.some(item => item.title === "Nested child"));
  const child = nested.popups.find(item => item.title === "Nested child")!;
  expect(child.sourcePopupId).toBe(id);
  expect(nested.selectedPopupId).toBe(child.id);
  await click(browser, 70, 20, child.id);
  expect((await waitFor(() => list(browser), value => value.popups.length === 1)).selectedPopupId).toBe(id);
  await click(browser, 220, 125, id);
  expect((await waitFor(() => list(browser), value => value.popups.length === 0)).selectedPopupId).toBeNull();
  expect(await browser.call("evaluate", { script: "window.token" })).toBe("retained root");
  expect((await browser.nativeWindows()).every(value => !value.focused && value.opacity === 0 && value.inputRectangles === 0 && value.overrideRedirect)).toBe(true);
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("unsupported child native controls cancel without GTK dialogs or losing retained pages", () => withBrowser(async browser => {
  await load(browser, "", `<!doctype html><title>Owned popup</title><style>body{margin:0;background:#0088cc}input,button,select{position:absolute;left:10px;width:140px;height:35px}</style>
<input id="field" style="top:10px" value="retained"><input type="file" style="top:60px"><input type="color" style="top:110px" value="#0088cc">
<select style="top:160px"><option>First</option><option>Second</option></select><button style="top:160px;left:170px" onclick="print()">Print</button>
<button id="oversized" style="top:60px;left:170px">Oversized dialog</button>
<script>field.oninput=()=>opener.postMessage({kind:'control-input',value:field.value},'*');oversized.onclick=()=>opener.postMessage({kind:'oversized-dialog-result',accepted:confirm('Ω'.repeat(8193))},'*')</script>`);
  const id = (await open(browser)).selectedPopupId!;
  const initialWindows = await browser.nativeWindows();
  expect(initialWindows).toHaveLength(1);
  for (const { x, y, code } of [
    { x: 70, y: 75, code: "POPUP_FILE_CHOOSER_UNSUPPORTED" },
    { x: 70, y: 125, code: "POPUP_COLOR_CHOOSER_UNSUPPORTED" },
    { x: 70, y: 175, code: "POPUP_OPTION_MENU_UNSUPPORTED" },
    { x: 230, y: 175, code: "POPUP_PRINT_UNSUPPORTED" },
  ]) {
    await click(browser, x, y, id);
    await waitFor(async () => browser.events.filter(value => value.event === "popup_error"), values => values.some(value => value.popupId === id && value.error && typeof value.error === "object" && "code" in value.error && value.error.code === code));
    expect((await list(browser)).lastNotice).toMatchObject({ popupId: id, code });
    expect(await browser.nativeWindows()).toEqual(initialWindows);
  }
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { popupId: id, phase, button: "right", x: 290, y: 220 });
  await waitFor(async () => browser.events.filter(value => value.event === "popup_error"), values => values.some(value => value.popupId === id && value.error && typeof value.error === "object" && "code" in value.error && value.error.code === "POPUP_CONTEXT_MENU_UNSUPPORTED"));
  expect((await list(browser)).lastNotice).toMatchObject({ popupId: id, code: "POPUP_CONTEXT_MENU_UNSUPPORTED" });
  await click(browser, 230, 75, id);
  expect((await waitFor(() => records(browser), values => values.some(value => value.kind === "oversized-dialog-result"))).at(-1)).toMatchObject({ data: { accepted: false } });
  expect((await list(browser)).lastNotice).toMatchObject({ popupId: id, code: "DIALOG_TOO_LARGE", message: "Script dialog message exceeds 16 KiB" });
  await click(browser, 70, 25, id); await key(browser, id, "a", true);
  await browser.call("ime", { popupId: id, action: "commit", text: "after cancellation Ω" });
  expect((await waitFor(() => records(browser), values => values.some(value => value.kind === "control-input"))).at(-1)).toMatchObject({ data: { value: "after cancellation Ω" } });
  expect(await browser.call("evaluate", { script: "window.token" })).toBe("retained root");
  expect(await browser.nativeWindows()).toEqual(initialWindows);
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("eight retained children refuse a ninth trusted open without native windows or lost pages", () => withBrowser(async browser => {
  await load(browser, "", popupHtml() + "<script>window.name=''</script>");
  const ids: string[] = [];
  for (let count = 1; count <= 8; count++) {
    const opened = await open(browser, 30, count);
    ids.push(opened.selectedPopupId!);
    await browser.call("popup_select", { popupId: null });
  }
  expect(new Set(ids).size).toBe(8);
  await click(browser, 70, 30);
  await waitFor(async () => browser.events.filter(value => value.event === "popup_error"), values => values.some(value => value.popupId === null && value.error && typeof value.error === "object" && "code" in value.error && value.error.code === "POPUP_LIMIT"));
  const retained = await list(browser);
  expect(retained.popups.map(value => value.id)).toEqual(ids);
  expect(retained.selectedPopupId).toBeNull();
  expect(retained.lastNotice).toMatchObject({ popupId: null, code: "POPUP_LIMIT" });
  for (const id of ids) {
    expect(await browser.call("popup_inspect", { popupId: id })).toMatchObject({ title: "Owned popup", ready: true });
    await browser.call("popup_close", { popupId: id });
  }
  await waitFor(() => list(browser), value => value.popups.length === 0);
  expect((await list(browser)).lastNotice).toMatchObject({ popupId: null, code: "POPUP_LIMIT" });
  expect(await browser.call("evaluate", { script: "window.token" })).toBe("retained root");
  const windows = await browser.nativeWindows();
  expect(windows).toHaveLength(1);
  expect(windows[0]).toMatchObject({ overrideRedirect: true, focused: false, opacity: 0, inputRectangles: 0 });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 20_000);

test.skipIf(!available)("retained child IME mirrors native changes across presentation and different or password fields", () => withBrowser(async browser => {
  await load(browser, "", `<!doctype html><title>Owned popup</title><style>input{position:absolute;left:10px;width:220px;height:35px}</style>
<input id="field" style="top:10px" value="original"><input id="other" style="top:60px" value="different field"><input id="private" type="password" style="top:110px" value="private secret">
<script>document.addEventListener('input',e=>opener.postMessage({kind:'retained-input',id:e.target.id,value:e.target.type==='password'?null:e.target.value},'*'))</script>`);
  const id = (await open(browser)).selectedPopupId!;
  await browser.call("ime_subscribe", { enabled: true });
  await waitFor(async () => browser.events.some(value => value.event === "ime"), Boolean);
  const metadata = () => z.object({ serial: z.number(), focused: z.boolean(), purpose: z.string(), surrounding: z.object({ text: z.string() }).nullable() }).parse(browser.events.filter(value => value.event === "ime").at(-1));
  await click(browser, 100, 25, id); await key(browser, id, "a", true);
  await waitFor(async () => metadata(), value => value.focused && value.surrounding?.text === "original");
  await browser.call("ime", { popupId: id, action: "commit", text: "日本語😀" });
  await waitFor(async () => metadata(), value => value.surrounding?.text === "日本語😀");
  let serial = metadata().serial;
  await browser.call("focus", { popupId: id, focused: false });
  await waitFor(async () => metadata(), value => value.serial > serial && !value.focused);
  expect(metadata().surrounding).toBeNull();
  await browser.call("popup_select", { popupId: null });
  await browser.call("popup_select", { popupId: id });
  await browser.call("focus", { popupId: id, focused: true });
  await waitFor(async () => metadata(), value => value.serial > serial && value.focused && value.surrounding?.text === "日本語😀");
  await click(browser, 100, 75, id);
  await waitFor(async () => metadata(), value => value.focused && value.surrounding?.text === "different field");
  serial = metadata().serial;
  await click(browser, 100, 125, id);
  await waitFor(async () => metadata(), value => value.serial > serial && value.purpose === "password");
  expect(metadata().surrounding?.text ?? "").not.toContain("different field");
  expect(metadata().surrounding?.text ?? "").not.toContain("private secret");
  await browser.call("focus", { popupId: id, focused: false });
  await browser.call("focus", { popupId: id, focused: true });
  await click(browser, 100, 125, id);
  expect(metadata().surrounding?.text ?? "").not.toContain("private secret");
  for (const event of browser.events.filter(value => value.event === "ime" && value.purpose === "password")) {
    const value = z.object({ surrounding: z.object({ text: z.string() }).nullable() }).parse(event);
    expect(value.surrounding?.text ?? "").not.toContain("日本語");
    expect(value.surrounding?.text ?? "").not.toContain("different field");
  }
  expect(browser.events.filter(value => value.event === "ime").every(value => !JSON.stringify(value).includes("private secret"))).toBe(true);
  await click(browser, 100, 25, id);
  await waitFor(async () => metadata(), value => value.focused && value.purpose === "free-form" && value.surrounding?.text === "日本語😀");
  await key(browser, id, "End");
  await browser.call("ime", { popupId: id, action: "commit", text: "β" });
  await waitFor(async () => metadata(), value => value.surrounding?.text === "日本語😀β");
  expect((await waitFor(() => records(browser), values => values.some(value => value.kind === "retained-input" && value.data && typeof value.data === "object" && "value" in value.data && value.data.value === "日本語😀β"))).at(-1)).toMatchObject({ data: { id: "field", value: "日本語😀β" } });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("same-view navigation keeps only current native IME text for changed, identical and password pages", async () => {
  const page = (value: string, type = "text") => `<!doctype html><style>input{position:absolute;left:10px;top:10px;width:220px;height:35px}</style><input autofocus type="${type}" value="${value}">`;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const name = new URL(request.url).pathname;
    return new Response(page(name === "/private" ? "private secret" : name === "/empty" ? "" : "new page text", name === "/private" ? "password" : "text"), { headers: { "content-type": "text/html" } });
  } });
  try { await withBrowser(async browser => {
    await browser.call("load", { html: page(""), width: 320, height: 200, dpr: 1, generation: 1 });
    await browser.call("focus", { focused: true });
    await browser.call("ime_subscribe", { enabled: true });
    await waitFor(async () => browser.events.some(value => value.event === "ime"), Boolean);
    const metadata = () => z.object({ focused: z.boolean(), purpose: z.string(), target: targetSchema, surrounding: z.object({ text: z.string() }).nullable(), caret: z.unknown() }).parse(browser.events.filter(value => value.event === "ime").at(-1));
    await waitFor(async () => metadata(), value => value.focused);
    expect(metadata().surrounding?.text ?? "").toBe("");
    await browser.call("ime", { action: "preedit", text: "日", cursor: 1 });
    expect(await browser.call("evaluate", { script: "document.querySelector('input').value" })).toBe("日");
    await browser.call("ime", { action: "commit", text: "日" });
    await waitFor(async () => metadata(), value => value.surrounding?.text === "日");
    await browser.call("load", { html: page("prior page text"), width: 320, height: 200, dpr: 1, generation: 2 });
    await waitFor(async () => metadata(), value => value.focused && value.surrounding?.text === "prior page text");
    for (const path of ["/new", "/identical", "/private", "/empty"]) {
      const navigation = metadata().target.navigationSerial;
      const start = browser.events.length;
      await browser.call("evaluate", { script: `location.href=${JSON.stringify(`http://127.0.0.1:${server.port}${path}`)};null` });
      await waitFor(() => browser.call("evaluate", { script: "location.pathname" }), value => value === path);
      if (path === "/identical") {
        // WebKit keeps its duplicate-suppression cache across navigation. An
        // unchanged new document must remain unavailable until a native update.
        await Bun.sleep(60);
        expect(metadata()).toMatchObject({ focused: true, surrounding: null, caret: null });
        await expect(browser.call("ime", { action: "delete", offset: 0, count: 1 })).rejects.toMatchObject({ code: "NOT_READY" });
        await browser.call("ime", { action: "preedit", text: "一", cursor: 1 });
        expect(await browser.call("evaluate", { script: "document.querySelector('input').value" })).toBe("一new page text");
        await browser.call("ime", { action: "cancel" });
        expect(await browser.call("evaluate", { script: "document.querySelector('input').value" })).toBe("new page text");
        await browser.call("ime", { action: "commit", text: "β" });
      }
      const expected = path === "/empty" ? "" : path === "/identical" ? "βnew page text" : "new page text";
      await waitFor(async () => metadata(), value => value.target.navigationSerial > navigation && value.focused && (path === "/private" ? value.purpose === "password" : value.surrounding?.text === expected && value.purpose === "free-form"));
      if (path === "/new") expect(metadata().caret).toBeNull();
      for (const event of browser.events.slice(start).filter(value => value.event === "ime")) {
        const state = z.object({ focused: z.boolean(), target: targetSchema, surrounding: z.object({ text: z.string() }).nullable() }).parse(event);
        if (state.focused && state.surrounding !== null && state.target.navigationSerial > navigation) {
          if (path === "/private") {
            expect(state.surrounding?.text ?? "").not.toContain("new page text");
            expect(state.surrounding?.text ?? "").not.toContain("private secret");
          } else if (path === "/identical") expect(["new page text", "βnew page text"]).toContain(state.surrounding.text);
          else expect(state.surrounding.text).toBe(expected);
        }
      }
    }
    expect(browser.events.filter(value => value.event === "ime").every(value => !JSON.stringify(value).includes("private secret"))).toBe(true);
    expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
  }); } finally { await server.stop(true); }
}, 15_000);
