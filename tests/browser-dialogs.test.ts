import { expect, test } from "bun:test";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const dialogSchema = z.object({ id: z.uuid(), type: z.enum(["alert", "confirm", "prompt", "before_unload"]),
  message: z.string(), defaultText: z.string().nullable(), popupId: z.uuid().nullable() }).strict();
const listSchema = z.object({ dialogs: z.array(dialogSchema).max(8) }).strict();
const eventSchema = z.object({ event: z.literal("dialogs"), dialogs: z.array(dialogSchema).max(8) }).strict();

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Dialog state did not arrive: ${JSON.stringify(await read())}`);
}

async function dialogs(browser: Browser) { return listSchema.parse(await browser.call("dialog_list")).dialogs; }
async function pending(browser: Browser) { return (await waitFor(() => dialogs(browser), values => values.length === 1))[0]!; }
async function results(browser: Browser) { return z.array(z.unknown()).parse(await browser.call("evaluate", { script: "window.results" })); }

async function loadFrame(browser: Browser, body: string, allowModals = false) {
  const element = newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 280,
    customData: { generationData: { status: "done", html: body } } });
  const resolution = resolveEmbed(element, "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe was not resolved");
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  // Source embeds intentionally omit allow-modals. Only the bridge fixture adds
  // it while retaining an opaque origin; production sandbox policy is unchanged.
  const sandbox = resolution.attributes.sandbox + (allowModals ? " allow-modals" : "");
  await browser.call("load", { html: `<!doctype html><style>body{margin:0}iframe{border:0;width:320px;height:280px}</style><iframe id="frame" sandbox="${sandbox}" allow="${resolution.attributes.allow}" srcdoc="${escaped}" onload="window.loads++"></iframe><script>window.loads=0;window.results=[];addEventListener('message',event=>results.push({...event.data,origin:event.origin}))</script>`,
    width: 420, height: 340, dpr: 1, generation: 1 });
  await waitFor(() => results(browser), values => values.length > 0);
  await browser.call("focus", { focused: true });
}

async function clickStart(browser: Browser, y = 30) {
  await browser.call("pointer", { phase: "down", x: 70, y });
  const completion = browser.call("pointer", { phase: "up", x: 70, y });
  // A modal may hold the input barrier until its independent control reply.
  void completion.catch(() => {});
  return { completion };
}

const fixture = `<!doctype html><style>body{margin:0}button{position:absolute;left:10px;width:140px;height:40px}</style>
<button id="alertButton" style="top:10px">Alert</button><button id="confirmButton" style="top:60px">Confirm</button>
<button id="promptButton" style="top:110px">Prompt</button><button id="leaveButton" style="top:160px">Leave</button>
<script>function report(kind,value){parent.postMessage({kind,value},'*')}
alertButton.onclick=e=>{alert('opaque alert Ω');report('alert',{continued:true,trusted:e.isTrusted})};
confirmButton.onclick=()=>report('confirm',confirm('opaque confirm'));
promptButton.onclick=()=>report('prompt',prompt('opaque prompt','default Ω'));
leaveButton.onclick=()=>{location.href='about:blank'};
onbeforeunload=e=>{e.preventDefault();e.returnValue='pending iframe data'};report('ready',true)</script>`;

test.skipIf(!available)("source iframe sandbox keeps modal calls suppressed without changing its permissions", () => withBrowser(async browser => {
  await loadFrame(browser, fixture);
  for (const y of [30, 80, 130]) await (await clickStart(browser, y)).completion;
  expect((await waitFor(() => results(browser), values => values.length === 4)).slice(1)).toEqual([
    { kind: "alert", value: { continued: true, trusted: true }, origin: "null" },
    { kind: "confirm", value: false, origin: "null" }, { kind: "prompt", value: null, origin: "null" },
  ]);
  expect(await dialogs(browser)).toEqual([]);
  expect(browser.events.filter(value => value.event === "dialogs")).toEqual([]);
  expect(browser.errors).toEqual([]);
  expect(await browser.finish()).toBe(0);
}), 10_000);

test.skipIf(!available)("opaque allow-modals iframe dialogs retain async ownership, validate choices and preserve beforeunload Stay/Leave", () => withBrowser(async browser => {
  await loadFrame(browser, fixture, true);
  expect(await dialogs(browser)).toEqual([]);
  let resultCount = 1;
  for (const scenario of [
    { y: 30, type: "alert", message: "opaque alert Ω", accept: true, expected: { kind: "alert", value: { continued: true, trusted: true }, origin: "null" } },
    { y: 80, type: "confirm", message: "opaque confirm", accept: true, expected: { kind: "confirm", value: true, origin: "null" } },
    { y: 80, type: "confirm", message: "opaque confirm", accept: false, expected: { kind: "confirm", value: false, origin: "null" } },
    { y: 130, type: "prompt", message: "opaque prompt", accept: true, text: "native answer Ω", expected: { kind: "prompt", value: "native answer Ω", origin: "null" } },
    { y: 130, type: "prompt", message: "opaque prompt", accept: false, expected: { kind: "prompt", value: null, origin: "null" } },
  ]) {
    const { completion } = await clickStart(browser, scenario.y);
    const dialog = await pending(browser);
    expect(dialog).toMatchObject({ type: scenario.type, message: scenario.message, defaultText: scenario.type === "prompt" ? "default Ω" : null });
    await Bun.sleep(30);
    expect(await dialogs(browser)).toEqual([dialog]);
    for (const window of await browser.nativeWindows()) {
      expect(window).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
    }
    if (scenario.type === "alert") {
      await expect(browser.call("dialog_respond", { dialogId: dialog.id, accept: false })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
      await expect(browser.call("dialog_respond", { dialogId: dialog.id, accept: true, text: "forbidden" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    if (scenario.type === "confirm") {
      await expect(browser.call("dialog_respond", { dialogId: dialog.id, accept: scenario.accept, text: "forbidden" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    const params = { dialogId: dialog.id, accept: scenario.accept, ...("text" in scenario ? { text: scenario.text } : {}) };
    expect(await browser.call("dialog_respond", params)).toEqual({ responded: true, dialogId: dialog.id });
    await completion;
    resultCount++;
    expect((await waitFor(() => results(browser), values => values.length === resultCount)).at(-1)).toEqual(scenario.expected);
    expect(await dialogs(browser)).toEqual([]);
    await expect(browser.call("dialog_respond", params)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
  const loadCount = z.number().parse(await browser.call("evaluate", { script: "window.loads" }));
  for (const accept of [false, true]) {
    const { completion } = await clickStart(browser, 180);
    const dialog = await pending(browser);
    expect(dialog).toMatchObject({ type: "before_unload", message: "pending iframe data", defaultText: null });
    await expect(browser.call("dialog_respond", { dialogId: dialog.id, accept, text: "forbidden" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    await browser.call("dialog_respond", { dialogId: dialog.id, accept });
    await completion;
    if (!accept) expect(await browser.call("evaluate", { script: "window.loads" })).toBe(loadCount);
    else await waitFor(() => browser.call("evaluate", { script: "window.loads" }), value => typeof value === "number" && value > loadCount);
  }
  const updates = browser.events.filter(value => value.event === "dialogs").map(value => eventSchema.parse(value).dialogs);
  expect(updates).toHaveLength(14);
  expect(updates.every((value, index) => value.length === (index % 2 === 0 ? 1 : 0))).toBe(true);
  expect(browser.errors).toEqual([]);
  expect(await browser.finish()).toBe(0);
}), 20_000);

test.skipIf(!available)("dialog controls bypass a blocked evaluator; strict text validation and native size limits never consume a valid request", () => withBrowser(async browser => {
  await browser.call("load", { html: "<!doctype html><title>Silent dialog control fixture</title>", width: 320, height: 200, dpr: 1, generation: 1 });
  let completed = false;
  const evaluation = browser.call("evaluate", { script: "prompt('Ω'.repeat(8192),'Ω'.repeat(32768))" }).then(value => { completed = true; return value; });
  void evaluation.catch(() => {});
  const dialog = await pending(browser);
  expect(dialog.type).toBe("prompt");
  expect(dialog.message).toBe("Ω".repeat(8192));
  expect(dialog.defaultText).toBe("Ω".repeat(32768));
  await Bun.sleep(30);
  expect(completed).toBe(false);
  for (const params of [
    { dialogId: dialog.id, accept: true }, { dialogId: dialog.id },
    { dialogId: dialog.id, accept: "true", text: "" }, { dialogId: dialog.id, accept: false, text: "" },
    { dialogId: dialog.id, accept: true, text: "bad\0text" }, { dialogId: dialog.id, accept: true, text: "\ud800" },
    { dialogId: dialog.id, accept: true, text: "Ω".repeat(32769) }, { dialogId: dialog.id, accept: true, text: "", unexpected: true },
    { dialogId: "not-a-uuid", accept: true, text: "" },
  ]) await expect(browser.call("dialog_respond", params)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(browser.call("dialog_list", { unexpected: true })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(browser.call("dialog_respond", { dialogId: crypto.randomUUID(), accept: true, text: "" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(completed).toBe(false);
  expect(await dialogs(browser)).toEqual([dialog]);
  await browser.call("dialog_respond", { dialogId: dialog.id, accept: true, text: "" });
  expect(await evaluation).toBe("");
  expect(await browser.call("evaluate", { script: "alert('Ω'.repeat(8193));'continued after rejected alert'" })).toBe("continued after rejected alert");
  expect(await browser.call("evaluate", { script: "prompt('too large default','Ω'.repeat(32769))" })).toBeNull();
  expect(await dialogs(browser)).toEqual([]);
  expect(browser.errors).toEqual([
    { code: "DIALOG_TOO_LARGE", message: "Script dialog message exceeds 16 KiB" },
    { code: "DIALOG_TOO_LARGE", message: "Script dialog default text exceeds 64 KiB" },
  ]);
  expect(browser.events.filter(value => value.event === "dialogs").map(value => eventSchema.parse(value).dialogs.length)).toEqual([1, 0]);
  expect(await browser.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("helper EOF releases a retained modal and all owned WebKit processes without replaying queued page work", () => withBrowser(async browser => {
  await browser.call("load", { html: "<!doctype html><title>Silent pending close fixture</title>", width: 320, height: 200, dpr: 1, generation: 1 });
  const evaluation = browser.call("evaluate", { script: "confirm('pending close');true" }).catch((error: unknown) => error);
  const dialog = await pending(browser);
  expect(dialog).toMatchObject({ type: "confirm", message: "pending close", defaultText: null });
  const queued = browser.call("evaluate", { script: "alert('must never replay')" }).catch((error: unknown) => error);
  expect(await browser.finish()).toBe(0);
  expect(await evaluation).toMatchObject({ code: "BROWSER_CLOSED" });
  expect(await queued).toMatchObject({ code: "BROWSER_CLOSED" });
  expect(browser.events.filter(value => value.event === "dialogs")).toHaveLength(1);
  expect(browser.errors).toEqual([]);
}), 15_000);
