import { expect, test } from "bun:test";
import { z } from "zod";
import { available, withBrowser } from "./fixtures/browser/client";

const metadataSchema = z.object({
  event: z.literal("ime"), generation: z.number().int().nonnegative(), serial: z.number().int().positive(),
  afterRequest: z.union([z.string(), z.number().int(), z.null()]),
  focused: z.boolean(), purpose: z.string(), hints: z.number().int(),
  surrounding: z.object({ text: z.string(), cursor: z.number().int().nonnegative(), selection: z.number().int().nonnegative() }).nullable(),
  caret: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullable(),
  preedit: z.object({ text: z.string(), cursor: z.number().int().nonnegative() }).nullable(),
});
const domSchema = z.object({ origin: z.literal("null"), target: z.string(), value: z.string(),
  start: z.number().nullable(), end: z.number().nullable(), direction: z.string().nullable(),
  events: z.array(z.object({ type: z.string(), trusted: z.boolean() })) });
const child = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:24px monospace}input,#edit{box-sizing:border-box;position:absolute;left:20px;width:560px;height:50px;font:24px monospace;padding:4px}input{top:20px}#edit{top:110px;border:1px solid #555;white-space:pre}</style><input id="entry" value="A😀B"><div id="edit" contenteditable="true">Edit 😀</div><script>
const events=[];function report(){const e=document.activeElement;parent.postMessage({target:e.id||e.tagName,value:e.value??e.textContent,start:e.selectionStart??null,end:e.selectionEnd??null,direction:e.selectionDirection??null,events},'*')}
for(const type of ['compositionstart','compositionupdate','compositionend','beforeinput','input','focusin','focusout','select','selectionchange'])document.addEventListener(type,e=>{events.push({type:e.type,trusted:e.isTrusted});report()});
addEventListener('message',e=>{if(e.data==='report')report()});report();</script>`;
const html = `<!doctype html><style>body{margin:0}iframe{position:absolute;left:20px;top:20px;width:620px;height:250px;border:0}</style><iframe sandbox="allow-scripts allow-forms" srcdoc="${child.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe><script>window.latest=null;addEventListener('message',e=>window.latest={...e.data,origin:e.origin})</script>`;

type Host = Parameters<Parameters<typeof withBrowser>[0]>[0];
function controls(host: Host) {
  const metadata = () => metadataSchema.parse(host.events.filter(event => event.event === "ime").at(-1));
  async function waitMetadata(predicate: (value: z.infer<typeof metadataSchema>) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const latest = host.events.filter(event => event.event === "ime").at(-1);
      if (latest && predicate(metadataSchema.parse(latest))) return metadataSchema.parse(latest);
      await Bun.sleep(20);
    }
    throw new Error(`IME metadata did not settle: ${JSON.stringify(host.events.at(-1))}`);
  }
  async function waitDOM(predicate: (value: z.infer<typeof domSchema>) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = domSchema.safeParse(await host.call("evaluate", { script: "window.latest" }));
      if (value.success && predicate(value.data)) return value.data;
      await Bun.sleep(20);
    }
    throw new Error(`Opaque editable did not settle: ${JSON.stringify(await host.call("evaluate", { script: "window.latest" }))}`);
  }
  async function key(key: string, modifiers: Record<string, boolean> = {}) {
    await host.call("key", { phase: "down", key, ...modifiers });
    await host.call("key", { phase: "up", key, ...modifiers });
  }
  async function click(x: number, y: number) {
    await host.call("pointer", { phase: "move", x, y });
    await host.call("pointer", { phase: "down", x, y });
    await host.call("pointer", { phase: "up", x, y });
  }
  return { metadata, waitMetadata, waitDOM, key, click };
}

test.skipIf(!available)("opaque inputs use native composition, selection replacement, cancellation and UTF16 deletion", () => withBrowser(async host => {
  const { waitDOM, waitMetadata, metadata, key, click } = controls(host);
  await host.call("load", { html, width: 680, height: 360, dpr: 1.5, generation: 1 });
  await host.call("focus", { focused: true });
  await expect(host.call("ime", { action: "preedit", text: "日", cursor: 1 })).rejects.toMatchObject({ code: "NOT_FOCUSED" });
  await expect(host.call("ime_subscribe", {})).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  expect(host.events.filter(event => event.event === "ime")).toEqual([]);
  await host.call("ime_subscribe", { enabled: true });
  await waitMetadata(value => !value.focused);
  await click(160, 65);
  await waitMetadata(value => value.focused && value.surrounding?.text === "A😀B");
  await key("End"); await key("ArrowLeft"); await key("ArrowLeft", { shift: true });
  await waitDOM(value => value.target === "entry" && value.start === 1 && value.end === 3 && value.direction === "backward");
  expect((await waitMetadata(value => value.surrounding?.cursor === 1 && value.surrounding?.selection === 5)).surrounding?.text).toBe("A😀B");
  await expect(host.call("ime", { action: "preedit", text: "日本😀", cursor: 3 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await expect(host.call("ime", { action: "commit", text: "\ud800" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  const preceding = metadata().afterRequest;
  let acknowledged = false;
  const composing = host.call("ime", { action: "preedit", text: "日本😀", cursor: 4 }).then(() => { acknowledged = true; });
  const composed = await waitMetadata(value => value.preedit?.text === "日本😀" && value.surrounding?.text === "AB");
  expect(acknowledged).toBe(true);
  expect(typeof composed.afterRequest).toBe("number");
  expect(Number(composed.afterRequest)).toBeGreaterThan(Number(preceding));
  const firstComposition = host.events.filter(event => event.event === "ime").map(event => metadataSchema.parse(event)).find(value => value.preedit?.text === "日本😀");
  expect(firstComposition?.surrounding?.text).toBe("AB");
  await composing;
  await waitDOM(value => value.value === "A日本😀B");
  expect((await waitMetadata(value => value.preedit?.text === "日本😀" && value.surrounding?.text === "AB")).preedit).toEqual({ text: "日本😀", cursor: 4 });
  await host.call("ime", { action: "commit", text: "日本😀" });
  await waitMetadata(value => value.preedit === null && value.surrounding?.text === "A日本😀B");
  await key("End");
  await host.call("ime", { action: "preedit", text: "取消😀", cursor: 4 });
  await waitDOM(value => value.value === "A日本😀B取消😀");
  await expect(host.call("ime", { action: "cancel", text: "unexpected" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await host.call("ime", { action: "cancel" });
  await waitDOM(value => value.value === "A日本😀B");
  await waitMetadata(value => value.preedit === null);

  await click(160, 155); await key("End");
  await waitMetadata(value => value.focused && value.surrounding?.text === "Edit 😀");
  await host.call("ime", { action: "preedit", text: "é日😀", cursor: 4 });
  await waitDOM(value => value.target === "edit" && value.value === "Edit 😀é日😀");
  await expect(host.call("ime", { action: "preedit", text: "é日😀", cursor: 0 })).rejects.toMatchObject({ code: "UNSUPPORTED" });
  await host.call("ime", { action: "unmark" });
  await waitMetadata(value => value.preedit === null && value.surrounding?.text === "Edit 😀é日😀");
  await expect(host.call("ime", { action: "delete", offset: -1, count: 1 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  await host.call("ime", { action: "delete", offset: -2, count: 2 });
  const final = await waitDOM(value => value.value === "Edit 😀é日");
  const eventTypes = new Set(final.events.map(event => event.type));
  for (const name of ["compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) expect(eventTypes.has(name)).toBe(true);
  expect(final.events.every(event => event.trusted)).toBe(true);
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("IME subscriptions preserve editable truth, reset on focus and follow viewport generations", () => withBrowser(async host => {
  const { waitDOM, waitMetadata, metadata, key, click } = controls(host);
  await host.call("load", { html, width: 680, height: 360, dpr: 1, generation: 7 });
  await host.call("focus", { focused: true }); await click(160, 65); await key("End");
  expect(host.events.filter(event => event.event === "ime")).toEqual([]);
  await host.call("ime_subscribe", { enabled: true });
  const initial = await waitMetadata(value => value.focused && value.surrounding?.cursor === 6);
  expect(initial).toMatchObject({ generation: 7, purpose: "free-form", preedit: null });
  await host.call("resize", { width: 700, height: 380, dpr: 1.5, generation: 8 });
  await waitMetadata(value => value.generation === 8 && value.focused);
  await host.call("ime_subscribe", { enabled: false });
  const count = host.events.filter(event => event.event === "ime").length;
  await key("x"); await waitDOM(value => value.value === "A😀Bx");
  expect(host.events.filter(event => event.event === "ime").length).toBe(count);
  await host.call("ime_subscribe", { enabled: true });
  await waitMetadata(value => value.surrounding?.text === "A😀Bx" && value.serial > initial.serial && value.generation === 8);
  await host.call("ime", { action: "preedit", text: "保留😀", cursor: 4 });
  await waitDOM(value => value.value === "A😀Bx保留😀");
  await host.call("focus", { focused: false });
  expect(await waitMetadata(value => !value.focused)).toMatchObject({ generation: 8, preedit: null, caret: null, surrounding: null });
  await host.call("evaluate", { script: "window.frames[0].postMessage('report','*')" });
  await waitDOM(value => value.value === "A😀Bx保留😀");
  await expect(host.call("ime", { action: "commit", text: "wrong field" })).rejects.toMatchObject({ code: "NOT_FOCUSED" });
  expect(await host.call("ime", { action: "cancel" })).toEqual({});
  const serials = host.events.filter(event => event.event === "ime").map(event => metadataSchema.parse(event).serial);
  expect(serials).toEqual([...new Set(serials)].sort((a, b) => a - b));
  expect(metadata().generation).toBe(8);
  expect((await host.nativeWindows()).every(window => !window.focused)).toBe(true);
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);
