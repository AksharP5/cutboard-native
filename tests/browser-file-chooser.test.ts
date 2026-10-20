import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const chooserSchema = z.object({ id: z.uuid(), popupId: z.uuid().nullable(), multiple: z.boolean(),
  mimeTypes: z.array(z.string()).max(128).nullable() }).strict();
const stateSchema = z.object({ choosers: z.array(chooserSchema).max(9),
  lastNotice: z.object({ popupId: z.uuid().nullable(), code: z.string(), message: z.string() }).nullable() }).strict();
const eventSchema = stateSchema.extend({ event: z.literal("file_choosers") });
const fileSchema = z.object({ name: z.string(), text: z.string() });

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`File chooser state did not arrive: ${JSON.stringify(await read())}`);
}

async function choices(browser: Browser) { return stateSchema.parse(await browser.call("file_chooser_list")); }
async function pending(browser: Browser) { return (await waitFor(() => choices(browser), value => value.choosers.length === 1)).choosers[0]!; }
async function click(browser: Browser, popupId: string | null = null, x = 70, y = 30) {
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { phase, x, y, ...(popupId ? { popupId } : {}) });
}

function form(marker: string, multiple = false, upload: string | null = null, accept = "image/png,.txt") {
  return `<!doctype html><meta charset=utf-8><style>body{margin:0}input{position:absolute;left:10px;top:10px;width:260px;height:40px}</style>
<input id="files" type="file" ${multiple ? "multiple" : ""} accept="${accept}">
<script>window.marker=${JSON.stringify(marker)};window.seen=[];
function report(extra={}){parent.postMessage({marker,...extra},'*');if(opener)opener.postMessage({marker,...extra},'*')}
files.onchange=async()=>{seen=await Promise.all(Array.from(files.files,async file=>({name:file.name,text:await file.text()})));report({seen});
const url=${JSON.stringify(upload)};if(url){const data=new FormData;for(const file of files.files)data.append('files',file);await fetch(url,{method:'POST',body:data})}};
report({ready:true})</script>`;
}

function sourceFrame(html: string) {
  const resolution = resolveEmbed(newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 200,
    customData: { generationData: { status: "done", html } } }), "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe was not resolved");
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><style>body{margin:0}iframe{border:0;width:320px;height:200px}</style>
<iframe id="frame" sandbox="${resolution.attributes.sandbox}" allow="${resolution.attributes.allow}" srcdoc="${escaped}"></iframe>
<script>window.seen=[];window.marker='';addEventListener('message',e=>{marker=e.data.marker;if(e.data.seen)seen=e.data.seen})</script>`;
}

async function load(browser: Browser, html: string, generation = 1) {
  await browser.call("load", { html, width: 340, height: 240, dpr: 1, generation });
  await browser.call("focus", { focused: true });
}
async function seen(browser: Browser) { return z.array(fileSchema).parse(await browser.call("evaluate", { script: "window.seen" })); }

test.skipIf(!available)("source opaque file chooser validates atomically and uploads exact percent, reserved and Unicode filenames", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-browser-files-"));
  const expected = [{ name: "literal%20name Ω.txt", text: "literal-percent bytes" },
    { name: "plain space 日本.txt", text: "Unicode bytes" }, { name: "hash#query?percent%2F%00 Ω.txt", text: "reserved bytes" }];
  const paths = expected.map(file => join(directory, file.name));
  await Promise.all(expected.map((file, index) => writeFile(paths[index]!, file.text)));
  await writeFile(join(directory, "literal name Ω.txt"), "wrong decoded file bytes");
  await mkdir(join(directory, "not-a-file"));
  await symlink(join(directory, "missing"), join(directory, "broken-link"));
  const uploads: Array<Array<z.infer<typeof fileSchema>>> = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const data = await request.formData();
    uploads.push(await Promise.all(data.getAll("files").map(async file => {
      if (!(file instanceof File)) throw new Error("Expected generated fixture file");
      return { name: file.name, text: await file.text() };
    })));
    return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
  } });
  try { await withBrowser(async browser => {
    await load(browser, sourceFrame(form("opaque source", true, `http://127.0.0.1:${server.port}/upload`)));
    await click(browser);
    const item = await pending(browser);
    expect(item).toMatchObject({ popupId: null, multiple: true, mimeTypes: ["image/png"] });
    expect(Object.keys(item).sort()).toEqual(["id", "mimeTypes", "multiple", "popupId"]);
    for (const invalid of [undefined, [], "not an array", [""], ["relative.txt"], ["bad\0path"], ["/\ud800"],
      Array.from({ length: 1001 }, () => paths[0])]) {
      await expect(browser.call("file_chooser_select", { chooserId: item.id, ...(invalid === undefined ? {} : { paths: invalid }) }))
        .rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    for (const invalid of [join(directory, "missing"), join(directory, "not-a-file"), join(directory, "broken-link")]) {
      await expect(browser.call("file_chooser_select", { chooserId: item.id, paths: [paths[0], invalid] }))
        .rejects.toMatchObject({ code: "FILE_NOT_SELECTABLE" });
    }
    await expect(browser.call("file_chooser_list", { extra: true })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    await expect(browser.call("file_chooser_cancel", { chooserId: item.id, paths })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect((await choices(browser)).choosers).toEqual([item]);
    expect(await seen(browser)).toEqual([]);
    expect(uploads).toEqual([]);

    // A normal evaluator blocked on a dialog cannot prevent control decisions.
    const evaluation = browser.call("evaluate", { script: "confirm('hold ordinary request')" });
    void evaluation.catch(() => {});
    const dialog = (await waitFor(async () => z.object({ dialogs: z.array(z.object({ id: z.uuid() })) }).parse(await browser.call("dialog_list")), value => value.dialogs.length === 1)).dialogs[0]!;
    expect(await browser.call("file_chooser_select", { chooserId: item.id, paths })).toEqual({ submitted: true, chooserId: item.id });
    expect((await choices(browser)).choosers).toEqual([]);
    await browser.call("dialog_respond", { dialogId: dialog.id, accept: false });
    expect(await evaluation).toBe(false);
    expect(await waitFor(() => seen(browser), value => value.length === 3)).toEqual(expected);
    expect(await waitFor(async () => uploads, value => value.length === 1)).toEqual([expected]);
    await expect(browser.call("file_chooser_cancel", { chooserId: item.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await click(browser);
    const cancelled = await pending(browser);
    expect(await browser.call("file_chooser_cancel", { chooserId: cancelled.id })).toEqual({ cancelled: true, chooserId: cancelled.id });
    expect(await seen(browser)).toEqual(expected);
    for (const native of await browser.nativeWindows()) expect(native).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
    expect(await browser.call("audio")).toMatchObject({ muted: true });
    expect(browser.events.filter(value => value.event === "file_choosers").map(value => eventSchema.parse(value).choosers.length)).toEqual([1, 0, 1, 0]);
    expect(browser.errors).toEqual([]);
    expect(await browser.finish()).toBe(0);
  }); } finally { await server.stop(true); await rm(directory, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!available)("escaped related child owns single-file choices and only the first valid decision wins", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-child-files-")), path = join(directory, "child%25 日本.txt");
  await writeFile(path, "child exact bytes");
  try { await withBrowser(async browser => {
    const child = JSON.stringify(form("child file")).replaceAll("</", "<\\/");
    await load(browser, sourceFrame(`<button style="position:absolute;left:10px;top:10px;width:150px;height:40px" onclick="const p=window.open('','files');p.document.write(${child.replaceAll('"', "&quot;")});p.document.close()">Open files</button><script>addEventListener('message',e=>parent.postMessage(e.data,'*'))</script>`));
    await click(browser);
    const popup = await waitFor(async () => z.object({ selectedPopupId: z.uuid().nullable() }).parse(await browser.call("popup_list")), value => value.selectedPopupId !== null);
    const popupId = popup.selectedPopupId!;
    await click(browser, popupId);
    const item = await pending(browser);
    expect(item).toMatchObject({ popupId, multiple: false });
    await expect(browser.call("file_chooser_select", { chooserId: item.id, paths: [path, path] })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect((await choices(browser)).choosers).toEqual([item]);
    const decisions = await Promise.allSettled([browser.call("file_chooser_select", { chooserId: item.id, paths: [path] }), browser.call("file_chooser_cancel", { chooserId: item.id })]);
    expect(decisions[0]).toEqual({ status: "fulfilled", value: { submitted: true, chooserId: item.id } });
    expect(decisions[1]).toMatchObject({ status: "rejected", reason: { code: "NOT_FOUND" } });
    expect(await waitFor(() => seen(browser), value => value.length === 1)).toEqual([{ name: "child%25 日本.txt", text: "child exact bytes" }]);
    await click(browser, popupId);
    const closeChoice = await pending(browser);
    await browser.call("popup_close", { popupId });
    await waitFor(() => choices(browser), value => value.choosers.length === 0);
    await expect(browser.call("file_chooser_select", { chooserId: closeChoice.id, paths: [path] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await browser.call("audio")).toMatchObject({ muted: true });
    expect(browser.errors).toEqual([]);
    expect(await browser.finish()).toBe(0);
  }); } finally { await rm(directory, { recursive: true, force: true }); }
}, 15_000);

test.skipIf(!available)("main and subframe replacements never receive old selections; pending controls are cancelled on EOF", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-replaced-files-"));
  const oldPath = join(directory, "old.txt"), freshPath = join(directory, "fresh.txt");
  await writeFile(oldPath, "old bytes"); await writeFile(freshPath, "fresh bytes");
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(form("new URL"), { headers: { "Content-Type": "text/html" } }) });
  try { await withBrowser(async browser => {
    for (const boundary of ["main", "srcdoc", "url"]) {
      await load(browser, boundary === "main" ? form("old main") : sourceFrame(form("old iframe")));
      await click(browser); const old = await pending(browser);
      if (boundary === "main") await load(browser, form("new main"), 2);
      else if (boundary === "srcdoc") await browser.call("evaluate", { script: `frame.srcdoc=${JSON.stringify(form("new srcdoc"))};null` });
      else await browser.call("evaluate", { script: `frame.removeAttribute('srcdoc');frame.src=${JSON.stringify(`http://127.0.0.1:${server.port}/new`)};null` });
      await waitFor(() => browser.call("evaluate", { script: "window.marker" }), value => value === (boundary === "main" ? "new main" : boundary === "srcdoc" ? "new srcdoc" : "new URL"));
      if (boundary === "main") await expect(browser.call("file_chooser_select", { chooserId: old.id, paths: [oldPath] })).rejects.toMatchObject({ code: "NOT_FOUND" });
      else expect(await browser.call("file_chooser_select", { chooserId: old.id, paths: [oldPath] })).toEqual({ submitted: true, chooserId: old.id });
      expect(await seen(browser)).toEqual([]);
      await click(browser); const fresh = await pending(browser);
      expect(fresh.id).not.toBe(old.id);
      await expect(browser.call("file_chooser_cancel", { chooserId: old.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await browser.call("file_chooser_select", { chooserId: fresh.id, paths: [freshPath] });
      expect(await waitFor(() => seen(browser), value => value.length === 1)).toEqual([{ name: "fresh.txt", text: "fresh bytes" }]);
    }
    await click(browser); await pending(browser);
    expect(await browser.finish()).toBe(0);
    expect(browser.errors).toEqual([]);
  }); } finally { await server.stop(true); await rm(directory, { recursive: true, force: true }); }
}, 15_000);

test.skipIf(!available)("oversized native chooser metadata is refused without a GTK picker or fatal page error", () => withBrowser(async browser => {
  const oversized = Array.from({ length: 129 }, (_, index) => `application/x-cutboard-${index}`).join(",");
  await load(browser, sourceFrame(form("oversized MIME", true, null, oversized)));
  await click(browser);
  const state = await waitFor(() => choices(browser), value => value.lastNotice?.code === "FILE_CHOOSER_TOO_LARGE");
  expect(state).toMatchObject({ choosers: [], lastNotice: { popupId: null, code: "FILE_CHOOSER_TOO_LARGE" } });
  expect(await browser.call("evaluate", { script: "window.marker" })).toBe("oversized MIME");
  for (const native of await browser.nativeWindows()) expect(native).toMatchObject({ overrideRedirect: true, inputRectangles: 0, focused: false, opacity: 0 });
  await load(browser, sourceFrame(form("valid request")), 2); await click(browser);
  const valid = await pending(browser);
  expect((await choices(browser)).lastNotice).toMatchObject({ code: "FILE_CHOOSER_TOO_LARGE" });
  await browser.call("file_chooser_cancel", { chooserId: valid.id });
  expect(browser.errors).toEqual([]);
  expect(await browser.finish()).toBe(0);
}), 10_000);
