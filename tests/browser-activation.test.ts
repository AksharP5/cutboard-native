import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { layoutEmbeds } from "../engine/embed-layout";
import { getDefaultAppState, newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

const eventSchema = z.object({
  type: z.string(), key: z.string().nullable(), detail: z.number().nullable(),
  trusted: z.literal(true), active: z.boolean(), origin: z.literal("null"),
});
const child = `<!doctype html><style>body{margin:0}button{position:absolute;left:20px;top:20px;width:200px;height:70px}</style><button>Run</button><script>
for(const type of ['mousedown','mouseup','click','keydown','keyup'])document.addEventListener(type,event=>parent.postMessage({type:event.type,key:event.key??null,detail:event.detail??null,trusted:event.isTrusted,active:navigator.userActivation.isActive},'*'));
</script>`;
const html = `<!doctype html><style>body{margin:0}iframe{position:absolute;left:40px;top:60px;width:300px;height:180px;border:0}</style><iframe sandbox="allow-scripts allow-forms" srcdoc="${child.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe><script>window.records=[];addEventListener('message',event=>records.push({...event.data,origin:event.origin}))</script>`;

test.skipIf(!available)("native input acknowledgements preserve trusted pointer and keyboard activation through click", () => withBrowser(async host => {
  await host.call("load", { html, width: 420, height: 300, dpr: 1, generation: 1 });
  await host.frame();
  await host.call("focus", { focused: true });
  await host.call("pointer", { phase: "down", x: 120, y: 110 });
  await host.call("pointer", { phase: "up", x: 120, y: 110 });
  async function records(count: number) {
    let current = z.array(eventSchema).parse(await host.call("evaluate", { script: "window.records" }));
    for (let attempt = 0; attempt < 100 && current.length < count; attempt++) {
      await Bun.sleep(20);
      current = z.array(eventSchema).parse(await host.call("evaluate", { script: "window.records" }));
    }
    return current;
  }
  const pointer = await records(3);
  expect(pointer.map(event => event.type)).toEqual(["mousedown", "mouseup", "click"]);
  expect(pointer.every(event => event.active)).toBe(true);
  expect(pointer.at(-1)?.detail).toBe(1);

  // Space activates the focused button on keyup. Its down acknowledgement must
  // retain browser activation until the default click occurs in the WebProcess.
  await host.call("key", { phase: "down", key: "space" });
  await host.call("key", { phase: "up", key: "space" });
  const keyboard = (await records(6)).slice(pointer.length);
  expect(keyboard.map(event => event.type)).toEqual(["keydown", "keyup", "click"]);
  expect(keyboard.every(event => event.active)).toBe(true);
  expect(keyboard.at(-1)?.detail).toBe(0);
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);

test.skipIf(!available)("switching or disabling an iframe releases its text focus while same-target layout updates retain it", () => withBrowser(async host => {
  const popupHtml = JSON.stringify("<!doctype html><title>Retained focus child</title><style>input{position:absolute;left:10px;top:10px;width:220px;height:40px}</style><input id=field><script>field.oninput=e=>opener.postMessage({popupValue:field.value,trusted:e.isTrusted},'*')</script>").replaceAll("<", "\\u003c");
  const elements = ["A", "B"].map((id, index) => ({ ...newIframeElement({ type: "iframe", x: 20 + index * 340, y: 20, width: 280, height: 180,
    customData: { generationData: { status: "done", html: `<!doctype html><meta charset=utf-8><style>body{margin:0}input,button{position:absolute;left:10px;width:220px;height:40px}input{top:10px}button{top:70px}</style><input id=entry><button id=openChild>Open child</button><script>const emit=(kind,trusted)=>parent.postMessage({frame:${JSON.stringify(id)},kind,value:entry.value,trusted},'*');entry.oninput=e=>emit('input',e.isTrusted);openChild.onclick=()=>{const child=window.open('about:blank','focus-child');child.document.write(${popupHtml});child.document.close()};addEventListener('message',e=>{if(e.data.popupValue!==undefined)parent.postMessage(e.data,'*')});emit('ready',false)</script>` } } }), id }));
  const state = { ...getDefaultAppState(), width: 720, height: 300, offsetLeft: 0, offsetTop: 0 };
  const plans = layoutEmbeds(elements, state);
  const recordSchema = z.object({ frame: z.enum(["A", "B"]), kind: z.enum(["ready", "input"]), value: z.string(), trusted: z.boolean(), origin: z.literal("null") });
  const records = async () => z.array(recordSchema).parse(await host.call("evaluate", { script: "window.records" }));
  async function waitRecords(count: number, kind: "ready" | "input") {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = await records();
      if (current.filter(record => record.kind === kind).length >= count) return current;
      await Bun.sleep(20);
    }
    throw new Error(`Expected ${count} iframe ${kind} messages`);
  }
  const focusedFrame = () => host.call("evaluate", { script: "document.activeElement?.closest('.embed')?.dataset.id??null" });
  const update = (next: typeof plans, active: string | null) => host.call("evaluate", { script: `window.cutboardEmbeds.update(${JSON.stringify(next)},${JSON.stringify(active)})` });
  async function click(plan: typeof plans[number]) {
    for (const phase of ["move", "down", "up"]) await host.call("pointer", { phase, x: plan.x + 40, y: plan.y + 30 });
  }
  async function rejectsEditing() {
    const before = await records();
    expect(await focusedFrame()).toBeNull();
    for (const phase of ["down", "up"]) await host.call("key", { phase, key: "q" });
    await expect(host.call("ime", { action: "commit", text: "must not edit" })).rejects.toMatchObject({ code: "NOT_FOCUSED" });
    expect(await records()).toEqual(before);
  }

  await host.call("load", { html: await readFile(new URL("../assets/browser-page.html", import.meta.url), "utf8"), width: 720, height: 300, dpr: 1, generation: 1 });
  await host.call("evaluate", { script: "window.records=[];window.popupRecords=[];addEventListener('message',e=>(e.data.frame?records:popupRecords).push({...e.data,origin:e.origin}));null" });
  await update(plans, "A");
  await waitRecords(2, "ready");
  await host.call("focus", { focused: true });
  await click(plans[0]!);
  await host.call("ime", { action: "commit", text: "A" });
  await waitRecords(1, "input");

  const moved = layoutEmbeds(elements.map(element => element.id === "A" ? { ...element, x: element.x + 5 } : element), state);
  await update(moved, "A");
  expect(await focusedFrame()).toBe("A");
  await host.call("ime", { action: "commit", text: "α" });
  expect((await waitRecords(2, "input")).at(-1)).toMatchObject({ frame: "A", value: "Aα", trusted: true });

  // Match the native switch sequence without choosing an editable field in B.
  await host.call("focus", { focused: false });
  await update(moved, "B");
  await host.call("evaluate", { script: "window.cutboardEmbeds.activate('B')" });
  await host.call("focus", { focused: true });
  await rejectsEditing();
  await click(moved[1]!);
  await host.call("ime", { action: "commit", text: "B" });
  expect((await waitRecords(3, "input")).at(-1)).toMatchObject({ frame: "B", value: "B", trusted: true });

  for (const [index, boundary] of ["locked", "noninteractive", "inactive"].entries()) {
    const next = moved.map(plan => plan.id !== "B" ? plan : { ...plan, locked: boundary === "locked", interactive: boundary !== "noninteractive" });
    await update(next, boundary === "inactive" ? null : "B");
    await rejectsEditing();
    await update(moved, "B");
    expect(await focusedFrame()).toBeNull();
    await click(moved[1]!);
    for (const phase of ["down", "up"]) await host.call("key", { phase, key: "End" });
    await host.call("ime", { action: "commit", text: "." });
    expect((await waitRecords(4 + index, "input")).at(-1)).toMatchObject({ frame: "B", value: "B" + ".".repeat(index + 1), trusted: true });
  }
  expect((await records()).filter(record => record.kind === "ready")).toHaveLength(2);

  await update(moved, "A");
  await host.call("popup_resize", { width: 320, height: 200, dpr: 1, generation: 2 });
  for (const phase of ["move", "down", "up"]) await host.call("pointer", { phase, x: moved[0]!.x + 40, y: moved[0]!.y + 100 });
  const popupState = async () => z.object({ selectedPopupId: z.string().nullable(), popups: z.array(z.object({ ready: z.boolean() })) }).parse(await host.call("popup_list"));
  let popupId: string | null = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await popupState();
    if (current.selectedPopupId && current.popups.every(popup => popup.ready)) { popupId = current.selectedPopupId; break; }
    await Bun.sleep(20);
  }
  if (!popupId) throw new Error("The source iframe must open its related child");
  for (const phase of ["move", "down", "up"]) await host.call("pointer", { popupId, phase, x: 40, y: 30 });
  await host.call("ime", { popupId, action: "commit", text: "retained" });
  await update(moved, "B");
  await host.call("evaluate", { script: "window.cutboardEmbeds.activate('B')" });
  expect((await popupState()).selectedPopupId).toBe(popupId);
  await host.call("ime", { popupId, action: "commit", text: "!" });
  const popupRecords = async () => z.array(z.object({ popupValue: z.string(), trusted: z.literal(true) }).passthrough()).parse(await host.call("evaluate", { script: "window.popupRecords" }));
  let messages = await popupRecords();
  // The input ACK does not drain child -> opener -> root posted-message tasks.
  for (let attempt = 0; attempt < 100 && messages.at(-1)?.popupValue !== "retained!"; attempt++) {
    await Bun.sleep(20);
    messages = await popupRecords();
  }
  expect(messages.at(-1)?.popupValue).toBe("retained!");
  expect((await popupState()).selectedPopupId).toBe(popupId);
  await host.call("popup_select", { popupId: null });
  await host.call("focus", { focused: true });
  await rejectsEditing();
  await host.call("popup_close", { popupId });
  expect(host.errors).toEqual([]);
  expect(await host.call("audio")).toEqual({ muted: true, playingAudio: false });
  expect(await host.finish()).toBe(0);
}), 20_000);
