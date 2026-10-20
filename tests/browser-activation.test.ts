import { expect, test } from "bun:test";
import { z } from "zod";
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
  const records = async () => z.array(eventSchema).parse(await host.call("evaluate", { script: "window.records" }));
  const pointer = await records();
  expect(pointer.map(event => event.type)).toEqual(["mousedown", "mouseup", "click"]);
  expect(pointer.every(event => event.active)).toBe(true);
  expect(pointer.at(-1)?.detail).toBe(1);

  // Space activates the focused button on keyup. Its down acknowledgement must
  // retain browser activation until the default click occurs in the WebProcess.
  await host.call("key", { phase: "down", key: "space" });
  await host.call("key", { phase: "up", key: "space" });
  const keyboard = (await records()).slice(pointer.length);
  expect(keyboard.map(event => event.type)).toEqual(["keydown", "keyup", "click"]);
  expect(keyboard.every(event => event.active)).toBe(true);
  expect(keyboard.at(-1)?.detail).toBe(0);
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);
