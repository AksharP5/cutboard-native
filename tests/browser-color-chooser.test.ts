import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const rgbaSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]);
const chooserSchema = z.object({ id: z.uuid(), popupId: z.uuid().nullable(), rgba: rgbaSchema }).strict();
const stateSchema = z.object({ choosers: z.array(chooserSchema).max(9),
  lastNotice: z.object({ popupId: z.uuid().nullable(), code: z.string(), message: z.string() }).nullable() }).strict();
const eventSchema = stateSchema.extend({ event: z.literal("color_choosers") });
const pageEventSchema = z.object({ type: z.string(), value: z.string(), trusted: z.boolean().optional() });

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Color chooser state did not arrive: ${JSON.stringify(await read())}`);
}
async function choices(browser: Browser) { return stateSchema.parse(await browser.call("color_chooser_list")); }
async function pending(browser: Browser) { return (await waitFor(() => choices(browser), value => value.choosers.length === 1)).choosers[0]!; }
async function records(browser: Browser) { return z.array(pageEventSchema).parse(await browser.call("evaluate", { script: "window.records" })); }
async function click(browser: Browser, popupId: string | null = null, x = 70, y = 30) {
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { phase, x, y, ...(popupId ? { popupId } : {}) });
}
async function load(browser: Browser, html: string, generation = 1) {
  await browser.call("load", { html, width: 360, height: 240, dpr: 1, generation });
  await browser.call("focus", { focused: true });
}
const colorInput = `<input id="color" type="color" value="#123456" style="position:absolute;left:10px;top:10px;width:140px;height:40px">`;
function form(body = colorInput) {
  return `<!doctype html><meta charset=utf-8><style>body{margin:0}</style>${body}<script>
function report(value){parent.postMessage(value,'*');if(opener)opener.postMessage(value,'*')}
window.records=[];addEventListener('message',e=>records.push(e.data));
for(const type of ['input','change'])color.addEventListener(type,e=>report({type,value:color.value,trusted:e.isTrusted}));
report({type:'ready',value:color.value})</script>`;
}
function sourceFrame(html: string) {
  const resolution = resolveEmbed(newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 200,
    customData: { generationData: { status: "done", html } } }), "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe was not resolved");
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><style>body{margin:0}iframe{border:0;width:320px;height:200px}</style>
<script>window.records=[];window.frameReady=false;addEventListener('message',e=>records.push(e.data))</script>
<iframe id="frame" onload="frameReady=true" sandbox="${resolution.attributes.sandbox}" allow="${resolution.attributes.allow}" srcdoc="${escaped}"></iframe>`;
}

test.skipIf(!available)("source opaque color chooser preserves native precision and previews real page input; cancel rolls back and finish retains", () => withBrowser(async browser => {
  await load(browser, sourceFrame(form()));
  await waitFor(() => records(browser), value => value.length === 1);
  const nativeWindows = await browser.nativeWindows();
  await click(browser); const chooser = await pending(browser);
  expect(chooser.popupId).toBeNull();
  expect(chooser.rgba).toEqual([Math.fround(18 / 255), Math.fround(52 / 255), Math.fround(86 / 255), 1]);
  const precision = [0.123456789012345, 0.987654321098765, 0.345678901234567, 0.456789012345678] satisfies z.infer<typeof rgbaSchema>;
  expect(await browser.call("color_chooser_set", { chooserId: chooser.id, rgba: precision })).toEqual({ chooser: { ...chooser, rgba: precision } });
  expect((await choices(browser)).choosers).toEqual([{ ...chooser, rgba: precision }]);
  expect(await waitFor(() => records(browser), value => value.length === 3)).toEqual([
    { type: "ready", value: "#123456" }, { type: "input", value: "#1ffc58", trusted: true }, { type: "change", value: "#1ffc58", trusted: true },
  ]);
  const transitions = browser.events.filter(value => value.event === "color_choosers").length;
  expect(await browser.call("color_chooser_set", { chooserId: chooser.id, rgba: precision })).toEqual({ chooser: { ...chooser, rgba: precision } });
  expect(browser.events.filter(value => value.event === "color_choosers")).toHaveLength(transitions);
  expect(await records(browser)).toHaveLength(3);
  expect(await browser.call("color_chooser_cancel", { chooserId: chooser.id })).toEqual({ cancelled: true, chooserId: chooser.id });
  expect(await waitFor(() => records(browser), value => value.length === 5)).toEqual([
    { type: "ready", value: "#123456" }, { type: "input", value: "#1ffc58", trusted: true }, { type: "change", value: "#1ffc58", trusted: true },
    { type: "input", value: "#123456", trusted: true }, { type: "change", value: "#123456", trusted: true },
  ]);
  await rejects(browser.call("color_chooser_finish", { chooserId: chooser.id }), { code: "NOT_FOUND" });
  await click(browser, null, 250, 100);
  await click(browser); const retained = await pending(browser);
  expect(retained.rgba).toEqual(chooser.rgba);
  await browser.call("color_chooser_set", { chooserId: retained.id, rgba: [0.5, 0.25, 0.75, 0.2] });
  expect((await waitFor(() => records(browser), value => value.length === 7)).slice(-2)).toEqual([
    { type: "input", value: "#8040bf", trusted: true }, { type: "change", value: "#8040bf", trusted: true },
  ]);
  expect(await browser.call("color_chooser_finish", { chooserId: retained.id })).toEqual({ finished: true, chooserId: retained.id });
  expect(await records(browser)).toHaveLength(7);
  await click(browser, null, 250, 100);
  await click(browser); const atomic = await pending(browser);
  expect(atomic.rgba).toEqual([Math.fround(128 / 255), Math.fround(64 / 255), Math.fround(191 / 255), 1]);
  expect(await browser.call("color_chooser_finish", { chooserId: atomic.id, rgba: [1, 0, 0, 1] })).toEqual({ finished: true, chooserId: atomic.id });
  expect((await waitFor(() => records(browser), value => value.length === 9)).slice(-2)).toEqual([
    { type: "input", value: "#ff0000", trusted: true }, { type: "change", value: "#ff0000", trusted: true },
  ]);
  expect((await choices(browser)).choosers).toEqual([]);
  expect(browser.events.filter(value => value.event === "color_choosers").map(value => eventSchema.parse(value).choosers.length)).toEqual([1, 1, 0, 1, 1, 0, 1, 0]);
  expect(await browser.nativeWindows()).toEqual(nativeWindows);
  expect(await browser.call("audio")).toMatchObject({ muted: true });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("color decisions validate before consuming and urgent preview or completion bypasses blocked JavaScript", () => withBrowser(async browser => {
  await load(browser, form()); await click(browser); const chooser = await pending(browser);
  for (const rgba of [undefined, null, [], [0, 0, 0], [0, 0, 0, 1, 1], [true, 0, 0, 1], ["0", 0, 0, 1], [-0.01, 0, 0, 1], [1.01, 0, 0, 1], [0, 0, 0, null]]) {
    for (const action of ["set", "finish"]) {
      if (rgba === undefined && action === "finish") continue;
      await rejects(browser.call(`color_chooser_${action}`, { chooserId: chooser.id, ...(rgba === undefined ? {} : { rgba }) }), { code: "INVALID_PARAMS" });
    }
  }
  await rejects(browser.call("color_chooser_set", { chooserId: chooser.id, rgba: [0, 0, 0, 1], extra: true }), { code: "INVALID_PARAMS" });
  await rejects(browser.call("color_chooser_cancel", { chooserId: chooser.id, rgba: [0, 0, 0, 1] }), { code: "INVALID_PARAMS" });
  await rejects(browser.call("color_chooser_list", { extra: true }), { code: "INVALID_PARAMS" });
  await rejects(browser.call("color_chooser_finish", { chooserId: "invalid" }), { code: "INVALID_PARAMS" });
  await rejects(browser.call("color_chooser_cancel", { chooserId: crypto.randomUUID() }), { code: "NOT_FOUND" });
  expect((await choices(browser)).choosers).toEqual([chooser]);
  expect(await records(browser)).toEqual([{ type: "ready", value: "#123456" }]);
  let completed = false;
  const evaluation = browser.call("evaluate", { script: "confirm('hold color decision')" }).then(value => { completed = true; return value; });
  void evaluation.catch(() => {});
  const dialog = await waitFor(async () => z.object({ dialogs: z.array(z.object({ id: z.uuid() })) }).parse(await browser.call("dialog_list")), value => value.dialogs.length === 1);
  expect(completed).toBe(false);
  expect(await browser.call("color_chooser_set", { chooserId: chooser.id, rgba: [0, 1, 0, 1] })).toEqual({ chooser: { ...chooser, rgba: [0, 1, 0, 1] } });
  const decisions = await Promise.allSettled([browser.call("color_chooser_finish", { chooserId: chooser.id, rgba: [0, 0, 1, 1] }), browser.call("color_chooser_cancel", { chooserId: chooser.id })]);
  expect(decisions[0]).toEqual({ status: "fulfilled", value: { finished: true, chooserId: chooser.id } });
  expect(decisions[1]).toMatchObject({ status: "rejected", reason: { code: "NOT_FOUND" } });
  expect(completed).toBe(false);
  await browser.call("dialog_respond", { dialogId: dialog.dialogs[0]!.id, accept: false });
  expect(await evaluation).toBe(false);
  expect((await waitFor(() => records(browser), value => value.at(-1)?.type === "change")).at(-1)).toEqual({ type: "change", value: "#0000ff", trusted: true });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("native color finished signals retire on blur, replacement and DOM removal; navigation and EOF cancel retained requests", () => withBrowser(async browser => {
  const body = `${colorInput}<input id="other" type="color" value="#abcdef" style="position:absolute;left:200px;top:10px;width:140px;height:40px"><input id="field" style="position:absolute;left:10px;top:90px">`;
  await load(browser, form(body)); await click(browser); const first = await pending(browser);
  await browser.call("color_chooser_set", { chooserId: first.id, rgba: [1, 0, 0, 1] });
  await click(browser, null, 270); const replacement = await pending(browser);
  expect(replacement.id).not.toBe(first.id);
  expect(replacement.rgba).toEqual([Math.fround(171 / 255), Math.fround(205 / 255), Math.fround(239 / 255), 1]);
  await rejects(browser.call("color_chooser_finish", { chooserId: first.id }), { code: "NOT_FOUND" });
  await click(browser, null, 70, 100);
  await waitFor(() => choices(browser), value => value.choosers.length === 0);
  await rejects(browser.call("color_chooser_cancel", { chooserId: replacement.id }), { code: "NOT_FOUND" });
  await click(browser); const removed = await pending(browser);
  await browser.call("evaluate", { script: "color.remove();null" });
  await waitFor(() => choices(browser), value => value.choosers.length === 0);
  await rejects(browser.call("color_chooser_set", { chooserId: removed.id, rgba: [0, 0, 0, 1] }), { code: "NOT_FOUND" });
  await load(browser, sourceFrame(form()), 2);
  await waitFor(() => records(browser), value => value.length === 1);
  await click(browser); const subframe = await pending(browser);
  await browser.call("evaluate", { script: `frame.srcdoc=${JSON.stringify(form())};null` });
  await waitFor(() => choices(browser), value => value.choosers.length === 0);
  await rejects(browser.call("color_chooser_finish", { chooserId: subframe.id }), { code: "NOT_FOUND" });
  await waitFor(() => records(browser), value => value.length === 2);
  await click(browser); const navigated = await pending(browser);
  await load(browser, form(), 3);
  await rejects(browser.call("color_chooser_finish", { chooserId: navigated.id }), { code: "NOT_FOUND" });
  await click(browser); await pending(browser);
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("escaped child color previews and cancellation keep real page values, and child closure retires the request", () => withBrowser(async browser => {
  const child = JSON.stringify(form()).replaceAll("</", "<\\/").replaceAll('"', "&quot;");
  await load(browser, sourceFrame(`<button style="position:absolute;left:10px;top:10px;width:150px;height:40px" onclick="const p=window.open('','colors');p.document.write(${child});p.document.close()">Open colors</button><script>addEventListener('message',e=>parent.postMessage(e.data,'*'))</script>`));
  await waitFor(() => browser.call("evaluate", { script: "window.frameReady" }), value => value === true);
  await click(browser);
  const popup = await waitFor(async () => z.object({ selectedPopupId: z.uuid().nullable() }).parse(await browser.call("popup_list")), value => value.selectedPopupId !== null);
  const popupId = popup.selectedPopupId!;
  await waitFor(() => records(browser), value => value.length === 1);
  const nativeWindows = await browser.nativeWindows();
  await click(browser, popupId); const chooser = await pending(browser);
  expect(chooser.popupId).toBe(popupId);
  await browser.call("color_chooser_set", { chooserId: chooser.id, rgba: [0, 1, 0, 1] });
  expect((await waitFor(() => records(browser), value => value.length === 3)).slice(-2)).toEqual([
    { type: "input", value: "#00ff00", trusted: true }, { type: "change", value: "#00ff00", trusted: true },
  ]);
  await browser.call("color_chooser_cancel", { chooserId: chooser.id });
  expect((await waitFor(() => records(browser), value => value.length === 5)).slice(-2)).toEqual([
    { type: "input", value: "#123456", trusted: true }, { type: "change", value: "#123456", trusted: true },
  ]);
  await click(browser, popupId, 250, 100);
  await click(browser, popupId); const closed = await pending(browser);
  await browser.call("popup_close", { popupId });
  await waitFor(() => choices(browser), value => value.choosers.length === 0);
  await rejects(browser.call("color_chooser_cancel", { chooserId: closed.id }), { code: "NOT_FOUND" });
  expect(await browser.nativeWindows()).toEqual(nativeWindows);
  for (const window of nativeWindows) expect(window).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  expect(await browser.call("audio")).toMatchObject({ muted: true });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);
