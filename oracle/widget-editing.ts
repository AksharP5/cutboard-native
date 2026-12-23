// Writes app/widget/fixtures/editing.json: what random keys do in Chromium's own text fields, with the keys of Linux.
// Run: bun oracle/widget-editing.ts
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromiumExecutable } from "../engine/chromium";

const executable = chromiumExecutable();
if (!executable) throw new Error("Chromium is not installed");
const profile = mkdtempSync(join(tmpdir(), "widget-editing-"));
const browser = Bun.spawn([executable, "--headless=new", "--no-sandbox", "--disable-gpu", "--font-render-hinting=none", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdout: "ignore", stderr: "pipe" });

async function connect() {
  let seen = "";
  for await (const chunk of browser.stderr) {
    seen += new TextDecoder().decode(chunk);
    const port = seen.match(/ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
    if (!port) continue;
    const targets: { type: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(targets.find(({ type }) => type === "page")!.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    const waiting = new Map<number, (answer: any) => void>();
    socket.onmessage = ({ data }) => { const answer = JSON.parse(String(data)); waiting.get(answer.id)?.(answer); };
    let last = 0;
    return (method: string, params: object = {}) => new Promise<any>((done, fail) => {
      const id = ++last;
      waiting.set(id, ({ result, error }) => { waiting.delete(id); if (error) fail(new Error(`${method}: ${error.message}`)); else done(result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  throw new Error("Chromium did not start");
}

let seed = 7;
const random = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const codes: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Backspace: 8, Delete: 46, Enter: 13, a: 65, z: 90, x: 88, " ": 32 };
const alt = 1, ctrl = 2, shift = 8;
const moves = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

const samples = [
  { area: false, text: "The quick, brown fox-jumps over it's 3.14 foo_bar  (end)." },
  { area: false, text: "héllo wörld 日本語テスト한국어 cafe\u0301 👩‍👩‍👧 ok 🇺🇸!" },
  { area: false, text: "שלום abc עולם 123 טוב" },
  { area: false, text: "price: שלום עולם now" },
  { area: true, text: "The quick brown fox jumps over the lazy dog and then sleeps.\n\nA second paragraph, with words.\nEnd" },
  { area: true, text: "  indented\n\ttabbed words here and there\n" },
];

try {
  const send = await connect();
  await send("Page.enable");
  const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  await evaluate(`document.body.innerHTML = '<style>*{margin:0;padding:0;border:0;outline:0;font:14px/18px "Liberation Sans"}</style><input id=line dir=auto style="width:260px"><textarea id=area dir=auto style="width:220px;height:300px;overflow:hidden;resize:none"></textarea>'`);
  const cases = [];
  for (let i = 0; i < 120; i++) {
    const { area, text: sample } = samples[i % samples.length]!;
    const from = [...new Intl.Segmenter().segment(sample)].map(({ index }) => index);
    const at = from[random(from.length)]!;
    await evaluate(`{const f=${area ? "area" : "line"};f.blur();f.remove();document.body.append(f);f.value=${JSON.stringify(sample)};f.focus();f.setSelectionRange(${at},${at})}`);
    const bytes = (value: string, offset: number) => Buffer.byteLength(value.slice(0, offset));
    const steps = [];
    for (let j = 0; j < 16; j++) {
      const roll = random(20);
      let key = moves[random(area ? 6 : 4) === 2 && !area ? 4 : random(6)]!, mods = 0;
      if (!area && key.startsWith("ArrowU")) key = "ArrowLeft";
      if (!area && key === "ArrowDown") key = "ArrowRight";
      if (roll < 14) mods = (random(3) === 0 ? ctrl : 0) | (random(3) === 0 ? shift : 0);
      else if (roll < 16) { key = "Backspace"; mods = random(4) === 0 ? ctrl : 0; }
      else if (roll < 17) { key = "Delete"; mods = random(4) === 0 ? ctrl : 0; }
      else if (roll < 19) key = random(3) === 0 && area ? "Enter" : random(2) ? "x" : " ";
      else if (random(3) === 0) { key = "a"; mods = ctrl; }
      // Up and down with Ctrl go by paragraph in some builds and do nothing in others.
      if (/Up|Down/.test(key)) mods &= shift;
      // Chromium forgets the column that up and down keep to in some of the edits between them only.
      if (/Up|Down/.test(key)) await evaluate(`(f=>{const [a,b,d]=[f.selectionStart,f.selectionEnd,f.selectionDirection];f.setSelectionRange(0,0);f.setSelectionRange(a,b,d)})(${area ? "area" : "line"})`);
      // At the edges of lines words are not this package's to find: `typeface` has fixtures of its own for that.
      const [now, caret] = await evaluate(`(f=>[f.value,f.selectionDirection==="backward"?f.selectionStart:f.selectionEnd])(${area ? "area" : "line"})`);
      if (mods & ctrl && (key === "ArrowLeft" ? now[caret - 1] : now[caret]) === "\n") mods &= shift;
      const typed = key === "Enter" ? "\r" : key.length === 1 && !mods ? key : undefined;
      const event = { key, code: key.length === 1 && key !== " " ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key, modifiers: mods, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
      await send("Input.dispatchKeyEvent", { type: typed ? "keyDown" : "rawKeyDown", ...event, text: typed });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      const [value, start, end, direction] = await evaluate(`(f=>[f.value,f.selectionStart,f.selectionEnd,f.selectionDirection])(${area ? "area" : "line"})`);
      const [anchor, head] = direction === "backward" ? [end, start] : [start, end];
      steps.push([`${mods & ctrl ? "ctrl+" : ""}${mods & alt ? "alt+" : ""}${mods & shift ? "shift+" : ""}${key}`, value, bytes(value, anchor), bytes(value, head)]);
    }
    cases.push({ area, text: sample, at: bytes(sample, at), steps });
  }
  const out = resolve(import.meta.dir, "../app/widget/fixtures");
  mkdirSync(out, { recursive: true });
  await Bun.write(join(out, "editing.json"), `[\n${cases.map((c) => JSON.stringify(c)).join(",\n")}\n]\n`);
  console.log(`${cases.length} cases`);
} finally {
  browser.kill();
  await browser.exited;
  rmSync(profile, { recursive: true, force: true });
}
