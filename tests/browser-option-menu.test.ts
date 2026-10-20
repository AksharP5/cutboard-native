import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const itemSchema = z.object({ index: z.number().int().nonnegative(), label: z.string(), tooltip: z.string().nullable(),
  enabled: z.boolean(), selected: z.boolean(), groupLabel: z.boolean(), groupChild: z.boolean() }).strict();
const menuSchema = z.object({ id: z.uuid(), popupId: z.uuid().nullable(), items: z.array(itemSchema).max(4096) }).strict();
const stateSchema = z.object({ menus: z.array(menuSchema).max(9),
  lastNotice: z.object({ popupId: z.uuid().nullable(), code: z.string(), message: z.string() }).nullable() }).strict();
const eventSchema = stateSchema.extend({ event: z.literal("option_menus") });

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Option menu state did not arrive: ${JSON.stringify(await read())}`);
}

async function menus(browser: Browser) { return stateSchema.parse(await browser.call("option_menu_list")); }
async function pending(browser: Browser) { return (await waitFor(() => menus(browser), value => value.menus.length === 1)).menus[0]!; }
async function click(browser: Browser, popupId: string | null = null, x = 80) {
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { phase, x, y: 30, ...(popupId ? { popupId } : {}) });
}
async function key(browser: Browser, key: string, popupId: string | null = null) {
  for (const phase of ["down", "up"]) await browser.call("key", { phase, key, ...(popupId ? { popupId } : {}) });
}
async function load(browser: Browser, html: string, generation = 1) {
  await browser.call("load", { html, width: 360, height: 240, dpr: 1, generation });
  await browser.call("focus", { focused: true });
}
async function records(browser: Browser) { return z.array(z.unknown()).parse(await browser.call("evaluate", { script: "window.records" })); }

const select = `<select id="choice" style="position:absolute;left:10px;top:10px;width:220px;height:40px">
<option value="first" selected title="First tooltip Ω">Same Ω</option><option disabled>Disabled</option>
<optgroup label="Group 日本"><option value="second" title="Second tooltip">Same Ω</option><option disabled>Disabled child</option></optgroup>
<option value="last">Last</option></select>`;
function form(body = select) {
  return `<!doctype html><meta charset=utf-8><style>body{margin:0}</style>${body}<script>
function report(value){parent.postMessage(value,'*');if(opener)opener.postMessage(value,'*')}
window.records=[];addEventListener('message',e=>records.push(e.data));
for(const type of ['input','change'])choice.addEventListener(type,e=>report({type,value:choice.value,index:choice.selectedIndex,trusted:e.isTrusted}));
report({ready:true})</script>`;
}
function sourceFrame(html: string) {
  const resolution = resolveEmbed(newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 200,
    customData: { generationData: { status: "done", html } } }), "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe was not resolved");
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><style>body{margin:0}iframe{border:0;width:320px;height:200px}</style>
<iframe id="frame" sandbox="${resolution.attributes.sandbox}" allow="${resolution.attributes.allow}" srcdoc="${escaped}"></iframe>
<script>window.records=[];addEventListener('message',e=>records.push(e.data))</script>`;
}

test.skipIf(!available)("source opaque option menu preserves native indices and flags, validates final choices and cancels without preview", () => withBrowser(async browser => {
  await load(browser, sourceFrame(form()));
  await waitFor(() => records(browser), value => value.length === 1);
  const nativeWindows = await browser.nativeWindows();
  await click(browser);
  const menu = await pending(browser);
  expect(menu.popupId).toBeNull();
  expect(menu.items).toEqual([
    { index: 0, label: "Same Ω", tooltip: "First tooltip Ω", enabled: true, selected: true, groupLabel: false, groupChild: false },
    { index: 1, label: "Disabled", tooltip: null, enabled: false, selected: false, groupLabel: false, groupChild: false },
    { index: 2, label: "Group 日本", tooltip: null, enabled: false, selected: false, groupLabel: true, groupChild: false },
    { index: 3, label: "Same Ω", tooltip: "Second tooltip", enabled: true, selected: false, groupLabel: false, groupChild: true },
    { index: 4, label: "Disabled child", tooltip: null, enabled: false, selected: false, groupLabel: false, groupChild: true },
    { index: 5, label: "Last", tooltip: null, enabled: true, selected: false, groupLabel: false, groupChild: false },
  ]);
  for (const index of [-1, 1, 2, 4, 6, 1.5, true, "3", undefined]) {
    await rejects(browser.call("option_menu_select", { menuId: menu.id, ...(index === undefined ? {} : { index }) }), { code: "INVALID_PARAMS" });
  }
  await rejects(browser.call("option_menu_list", { extra: true }), { code: "INVALID_PARAMS" });
  await rejects(browser.call("option_menu_cancel", { menuId: "invalid" }), { code: "INVALID_PARAMS" });
  expect((await menus(browser)).menus).toEqual([menu]);
  expect(await browser.nativeWindows()).toEqual(nativeWindows);
  expect(await browser.call("option_menu_select", { menuId: menu.id, index: 3 })).toEqual({ submitted: true, menuId: menu.id, index: 3 });
  expect(await waitFor(() => records(browser), value => value.length === 3)).toEqual([
    { ready: true }, { type: "input", value: "second", index: 2, trusted: true }, { type: "change", value: "second", index: 2, trusted: true },
  ]);
  await rejects(browser.call("option_menu_cancel", { menuId: menu.id }), { code: "NOT_FOUND" });
  await click(browser); const cancelled = await pending(browser);
  expect(cancelled.items.filter(value => value.selected).map(value => value.index)).toEqual([3]);
  expect(await browser.call("option_menu_cancel", { menuId: cancelled.id })).toEqual({ cancelled: true, menuId: cancelled.id });
  expect(await records(browser)).toHaveLength(3);
  expect((await menus(browser)).menus).toEqual([]);
  await click(browser); const navigated = await pending(browser);
  await browser.call("evaluate", { script: `frame.srcdoc=${JSON.stringify(form())};null` });
  await waitFor(() => menus(browser), value => value.menus.length === 0);
  expect((await waitFor(() => records(browser), value => value.length === 4)).at(-1)).toEqual({ ready: true });
  await rejects(browser.call("option_menu_select", { menuId: navigated.id, index: 0 }), { code: "NOT_FOUND" });
  expect(browser.events.filter(value => value.event === "option_menus").map(value => eventSchema.parse(value).menus.length)).toEqual([1, 0, 1, 0, 1, 0]);
  expect(await browser.nativeWindows()).toEqual(nativeWindows);
  expect(await browser.call("audio")).toMatchObject({ muted: true });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("root menu controls bypass blocked JavaScript and expire on native removal, keyboard replacement and navigation", () => withBrowser(async browser => {
  await load(browser, form(`${select}<select style="position:absolute;left:250px;top:10px;width:100px;height:40px"><option>Other</option><option>Next</option></select>`));
  await click(browser); const first = await pending(browser);
  let completed = false;
  const evaluation = browser.call("evaluate", { script: "confirm('hold menu decision')" }).then(value => { completed = true; return value; });
  void evaluation.catch(() => {});
  const dialog = await waitFor(async () => z.object({ dialogs: z.array(z.object({ id: z.uuid() })) }).parse(await browser.call("dialog_list")), value => value.dialogs.length === 1);
  expect(completed).toBe(false);
  expect((await menus(browser)).menus).toEqual([first]);
  await browser.call("option_menu_select", { menuId: first.id, index: 5 });
  expect(completed).toBe(false);
  await browser.call("dialog_respond", { dialogId: dialog.dialogs[0]!.id, accept: false });
  expect(await evaluation).toBe(false);
  expect(await waitFor(() => records(browser), value => value.length === 3)).toMatchObject([
    { ready: true }, { type: "input", value: "last" }, { type: "change", value: "last" },
  ]);
  await click(browser); const replaced = await pending(browser);
  await click(browser, null, 290);
  const replacement = (await waitFor(() => menus(browser), value => value.menus.length === 1 && value.menus[0]!.id !== replaced.id)).menus[0]!;
  expect(replacement.items.map(value => value.label)).toEqual(["Other", "Next"]);
  await rejects(browser.call("option_menu_select", { menuId: replaced.id, index: 0 }), { code: "NOT_FOUND" });
  await browser.call("option_menu_cancel", { menuId: replacement.id });
  await key(browser, "space"); const keyboard = await pending(browser);
  await browser.call("option_menu_cancel", { menuId: keyboard.id });
  await waitFor(() => menus(browser), value => value.menus.length === 0);
  await rejects(browser.call("option_menu_select", { menuId: keyboard.id, index: 0 }), { code: "NOT_FOUND" });
  await click(browser); const removed = await pending(browser);
  await browser.call("evaluate", { script: "choice.remove();null" });
  await waitFor(() => menus(browser), value => value.menus.length === 0);
  await rejects(browser.call("option_menu_cancel", { menuId: removed.id }), { code: "NOT_FOUND" });
  await load(browser, form(), 2); await click(browser); const navigated = await pending(browser);
  await load(browser, form(), 3);
  await rejects(browser.call("option_menu_select", { menuId: navigated.id, index: 0 }), { code: "NOT_FOUND" });
  await click(browser); await pending(browser);
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("escaped child option menu first decision wins and child closure releases retained native menu", () => withBrowser(async browser => {
  const child = JSON.stringify(form()).replaceAll("</", "<\\/").replaceAll('"', "&quot;");
  await load(browser, sourceFrame(`<button style="position:absolute;left:10px;top:10px;width:150px;height:40px" onclick="const p=window.open('','options');p.document.write(${child});p.document.close()">Open options</button><script>addEventListener('message',e=>parent.postMessage(e.data,'*'))</script>`));
  await click(browser);
  const popup = await waitFor(async () => z.object({ selectedPopupId: z.uuid().nullable() }).parse(await browser.call("popup_list")), value => value.selectedPopupId !== null);
  const popupId = popup.selectedPopupId!;
  await waitFor(() => records(browser), value => value.length === 1);
  await click(browser, popupId); const menu = await pending(browser);
  expect(menu.popupId).toBe(popupId);
  const results = await Promise.allSettled([browser.call("option_menu_select", { menuId: menu.id, index: 5 }), browser.call("option_menu_cancel", { menuId: menu.id })]);
  expect(results[0]).toEqual({ status: "fulfilled", value: { submitted: true, menuId: menu.id, index: 5 } });
  expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "NOT_FOUND" } });
  expect((await waitFor(() => records(browser), value => value.length === 3)).at(-1)).toMatchObject({ type: "change", value: "last", trusted: true });
  await click(browser, popupId); const closed = await pending(browser);
  await browser.call("popup_close", { popupId });
  await waitFor(() => menus(browser), value => value.menus.length === 0);
  await rejects(browser.call("option_menu_select", { menuId: closed.id, index: 0 }), { code: "NOT_FOUND" });
  for (const window of await browser.nativeWindows()) expect(window).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("oversized option menus are refused visibly without native GTK menus or losing the page", () => withBrowser(async browser => {
  for (const body of [
    `<select id="choice" style="width:220px;height:40px">${"<option>Option</option>".repeat(4097)}</select>`,
    `<select id="choice" style="width:220px;height:40px"><option>${"Ω".repeat(131073)}</option></select>`,
  ]) {
    await load(browser, form(body));
    await click(browser);
    expect(await waitFor(() => menus(browser), value => value.lastNotice?.code === "OPTION_MENU_TOO_LARGE")).toMatchObject({ menus: [], lastNotice: { popupId: null, code: "OPTION_MENU_TOO_LARGE" } });
    expect(await browser.call("evaluate", { script: "Boolean(document.getElementById('choice'))" })).toBe(true);
  }
  for (const window of await browser.nativeWindows()) expect(window).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  expect(browser.errors).toEqual([]); expect(await browser.finish()).toBe(0);
}), 15_000);
