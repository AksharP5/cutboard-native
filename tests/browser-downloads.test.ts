import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { resolveEmbed } from "../engine/embeds";
import { newIframeElement } from "../engine/upstream";
import { available, withBrowser } from "./fixtures/browser/client";

type Browser = Parameters<Parameters<typeof withBrowser>[0]>[0];
const recordSchema = z.object({ id: z.uuid(), uri: z.string().max(4096), suggestedName: z.string().min(1).max(255),
  status: z.enum(["requested", "in_progress", "finished", "failed", "cancelled"]), destination: z.string().nullable(),
  receivedBytes: z.number().int().nonnegative(), totalBytes: z.number().int().nonnegative().nullable(), error: z.string().max(2048).nullable() });
const listSchema = z.object({ downloads: z.array(recordSchema) });
const resultSchema = z.object({ download: recordSchema });
const eventSchema = z.object({ event: z.literal("download"), download: recordSchema });
const payload = Buffer.from("local embedded CSV\n".repeat(4096));

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Download state did not arrive: ${JSON.stringify(await read())}`);
}

async function isolatedBrowser(run: (browser: Browser, directory: string, downloads: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-download-test-"));
  const downloads = join(directory, "Downloads"), config = join(directory, "config");
  await Promise.all([mkdir(downloads), mkdir(config)]);
  await writeFile(join(config, "user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${downloads}"\n`);
  try {
    const python = Bun.env.CUTBOARD_BROWSER_PYTHON ?? Bun.which("python3") ?? "python3";
    const probe = Bun.spawnSync([python, "-c", "from gi.repository import GLib; print(GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD))"],
      { env: { ...process.env, XDG_CONFIG_HOME: config }, stdout: "pipe", stderr: "pipe" });
    expect(probe.exitCode).toBe(0); expect(probe.stdout.toString().trim()).toBe(downloads);
    await withBrowser(browser => run(browser, directory, downloads), { env: { XDG_CONFIG_HOME: config } });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function loadDownloadPage(browser: Browser, body: string) {
  const element = newIframeElement({ type: "iframe", x: 0, y: 0, width: 320, height: 220,
    customData: { generationData: { status: "done", html: body } } });
  const resolution = resolveEmbed(element, "light");
  if (resolution.status !== "ready" || resolution.content.type !== "document") throw new Error("Source iframe was not resolved");
  const attributes = resolution.attributes;
  const escaped = resolution.content.html.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  await browser.call("load", { html: `<!doctype html><style>html,body{margin:0}iframe{border:0;width:320px;height:220px}</style><iframe sandbox="${attributes.sandbox}" allow="${attributes.allow}" srcdoc="${escaped}"></iframe><script>window.child=null;addEventListener('message',e=>window.child=e.data)</script>`,
    width: 400, height: 280, dpr: 1, generation: 1 });
  await waitFor(() => browser.call("evaluate", { script: "window.child" }), value => Boolean(value && typeof value === "object" && "ready" in value));
  await browser.call("focus", { focused: true });
}

async function click(browser: Browser, x = 70, y = 35) {
  for (const phase of ["move", "down", "up"]) await browser.call("pointer", { phase, x, y });
}

const blobPage = `<!doctype html><style>body{margin:0}button{position:absolute;left:10px;top:10px;width:160px;height:50px}</style><button id="save">Download</button><script>
let count=0;save.onclick=e=>{const data=Uint8Array.from(atob(${JSON.stringify(payload.toString("base64"))}),c=>c.charCodeAt(0));const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/csv'}));a.download='report-'+(++count)+'.csv';a.click();parent.postMessage({ready:true,trusted:e.isTrusted},'*')};parent.postMessage({ready:true},'*')</script>`;

async function records(browser: Browser) { return listSchema.parse(await browser.call("download_list")).downloads; }
async function requested(browser: Browser, count: number, withName = true) {
  return (await waitFor(() => records(browser), values => values.length === count && values.at(-1)?.status === "requested"
    && (!withName || values.at(-1)?.suggestedName !== "download")))[count - 1]!;
}
async function terminal(browser: Browser, id: string) {
  return (await waitFor(() => records(browser), values => values.some(value => value.id === id && !["requested", "in_progress"].includes(value.status))))
    .find(value => value.id === id)!;
}
async function staging(directory: string) { return (await readdir(directory)).filter(name => name.startsWith(".cutboard-download-")); }

test.skipIf(!available)("source-sandbox downloads await a destination, preserve collisions, save exact bytes and report cancellation/failure", async () => {
  await isolatedBrowser(async (browser, directory, downloads) => {
    await loadDownloadPage(browser, blobPage);
    expect(await browser.call("download_list")).toEqual({ downloads: [] });
    await click(browser);
    const first = await requested(browser, 1);
    expect(first).toMatchObject({ suggestedName: "report-1.csv", destination: null, receivedBytes: 0, error: null });
    expect(await readdir(downloads)).toEqual([]);
    expect(await browser.call("evaluate", { script: "window.child.trusted" })).toBe(true);
    const occupied = join(directory, "occupied.csv"), link = join(directory, "link.csv");
    await writeFile(occupied, "preserve"); await symlink(join(directory, "missing"), link);
    for (const path of [occupied, link]) {
      await expect(browser.call("download_save", { downloadId: first.id, path })).rejects.toMatchObject({ code: "FILE_EXISTS" });
    }
    await expect(browser.call("download_save", { downloadId: first.id, path: "relative.csv" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect((await records(browser))[0]).toMatchObject({ status: "requested", destination: null });
    const path = join(directory, "saved.csv");
    const saving = resultSchema.parse(await browser.call("download_save", { downloadId: first.id, path })).download;
    expect(["in_progress", "finished"]).toContain(saving.status);
    expect(await terminal(browser, first.id)).toMatchObject({ status: "finished", destination: path, receivedBytes: payload.length, error: null });
    expect(await readFile(path)).toEqual(payload);
    expect(await readFile(occupied, "utf8")).toBe("preserve");
    await expect(browser.call("download_save", { downloadId: first.id, path: join(directory, "replayed") })).rejects.toMatchObject({ code: "DOWNLOAD_DECIDED" });
    await expect(browser.call("download_cancel", { downloadId: first.id })).rejects.toMatchObject({ code: "DOWNLOAD_TERMINAL" });
    await expect(browser.call("download_cancel", { downloadId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await click(browser);
    const second = await requested(browser, 2);
    expect(resultSchema.parse(await browser.call("download_cancel", { downloadId: second.id })).download.status).toBe("cancelled");
    await expect(browser.call("download_save", { downloadId: second.id, path: join(directory, "late.csv") })).rejects.toMatchObject({ code: "DOWNLOAD_DECIDED" });
    await click(browser);
    const third = await requested(browser, 3);
    await browser.call("download_save", { downloadId: third.id, path: join(directory, "absent-parent", "failed.csv") });
    expect(await terminal(browser, third.id)).toMatchObject({ status: "failed", destination: join(directory, "absent-parent", "failed.csv"), error: expect.any(String) });
    expect(await readdir(downloads)).toEqual([]);
    const events = browser.events.map(value => eventSchema.safeParse(value)).filter(value => value.success).map(value => value.data!.download);
    expect(events.some(value => value.id === first.id && value.status === "requested")).toBe(true);
    expect(events.some(value => value.id === first.id && value.status === "finished")).toBe(true);
    expect(events.some(value => value.id === second.id && value.status === "cancelled")).toBe(true);
    expect(events.some(value => value.id === third.id && value.status === "failed")).toBe(true);
    expect(await staging(directory)).toEqual([]);
    expect(browser.errors).toEqual([]);
    expect(await browser.finish()).toBe(0);
  });
}, 20_000);

test.skipIf(!available)("active download cancellation and helper EOF cancel real transfers without choosing a default destination", async () => {
  let opened = 0, cancelled = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    opened++;
    let delivered = 0;
    return new Response(new ReadableStream<Uint8Array>({ async pull(controller) {
      await Bun.sleep(15);
      if (delivered++ < 1024) controller.enqueue(new Uint8Array(16_384).fill(35));
      else controller.close();
    }, cancel() { cancelled++; } }), { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(1024 * 16_384), "Content-Disposition": "attachment; filename=slow.bin" } });
  } });
  try {
    await isolatedBrowser(async (browser, directory, downloads) => {
      const body = `<!doctype html><style>body{margin:0}a{display:block;padding:20px}</style><a href="http://127.0.0.1:${server.port}/slow" download>Download</a><script>parent.postMessage({ready:true},'*')</script>`;
      await loadDownloadPage(browser, body);
      await click(browser);
      const first = await requested(browser, 1), path = join(directory, "partial.bin");
      await browser.call("download_save", { downloadId: first.id, path });
      await waitFor(() => records(browser), values => values[0]!.receivedBytes > 0);
      expect(await Bun.file(path).exists()).toBe(false);
      expect(await staging(directory)).toHaveLength(1);
      const stopped = resultSchema.parse(await browser.call("download_cancel", { downloadId: first.id })).download;
      expect(stopped).toMatchObject({ status: "cancelled", destination: path });
      expect(stopped.receivedBytes).toBeGreaterThan(0);
      expect(stopped.receivedBytes).toBeLessThan(1024 * 16_384);
      await waitFor(async () => cancelled, count => count >= 1);
      await waitFor(() => staging(directory), values => values.length === 0);
      await click(browser);
      const second = await requested(browser, 2);
      expect(second.destination).toBeNull();
      await click(browser);
      const third = await requested(browser, 3), atEof = join(directory, "eof.bin");
      await browser.call("download_save", { downloadId: third.id, path: atEof });
      await waitFor(() => records(browser), values => values[2]!.receivedBytes > 0);
      expect(await staging(directory)).toHaveLength(1);
      expect(await browser.finish()).toBe(0);
      await waitFor(async () => cancelled, count => count >= 3);
      expect(opened).toBe(3);
      expect(await staging(directory)).toEqual([]);
      expect(await Bun.file(atEof).exists()).toBe(false);
      expect(await readdir(downloads)).toEqual([]);
      expect(browser.errors).toEqual([]);
    });
  } finally { await server.stop(true); }
}, 20_000);

test.skipIf(!available)("download overload is visible and retained records stay bounded without default writes", async () => {
  await isolatedBrowser(async (browser, _directory, downloads) => {
    const body = `<!doctype html><style>body{margin:0}button{position:absolute;left:10px;top:10px;width:160px;height:50px}</style><button id="start">Download</button><script>
start.onclick=async()=>{for(let i=0;i<81;i++){const a=document.createElement('a');a.href=i===0?${JSON.stringify(`data:text/plain;base64,${Buffer.alloc(16_384, 120).toString("base64")}`)}:URL.createObjectURL(new Blob(['x']));a.download=i===0?${JSON.stringify("../../nested\\safe\0.txt")}:('bounded-'+i+'.txt');a.click();await new Promise(resolve=>setTimeout(resolve,10))}};parent.postMessage({ready:true},'*')</script>`;
    await loadDownloadPage(browser, body); await click(browser);
    const values = await waitFor(() => records(browser), values => values.length === 80);
    expect(values.filter(value => value.status === "requested")).toHaveLength(16);
    const failures = values.filter(value => value.status === "failed");
    expect(failures).toHaveLength(64);
    expect(failures.every(value => value.error?.startsWith("DOWNLOAD_LIMIT:"))).toBe(true);
    expect(new Set(values.map(value => value.id)).size).toBe(80);
    expect(values[0]!.uri).toStartWith("data:"); expect(values[0]!.uri.length).toBe(4096);
    expect(values[0]!.suggestedName).not.toMatch(/[\\/\0]/);
    expect(await readdir(downloads)).toEqual([]);
    expect(browser.events.some(value => eventSchema.safeParse(value).success && eventSchema.parse(value).download.error?.startsWith("DOWNLOAD_LIMIT:"))).toBe(true);
    expect(browser.errors).toEqual([]);
    expect(await browser.finish()).toBe(0);
  });
}, 20_000);

test.skipIf(!available)("an explicit destination before response remains authoritative when the filename arrives", async () => {
  let response = Promise.withResolvers<Response>();
  const requestedResponse = Promise.withResolvers<void>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname === "/slow") { requestedResponse.resolve(); return response.promise; }
    return new Response('<!doctype html><style>body{margin:0}a{display:block;padding:20px}</style><a href="/slow" download>Download</a><script>window.ready=true</script>', { headers: { "content-type": "text/html" } });
  } });
  try {
    await isolatedBrowser(async (browser, directory, downloads) => {
      await browser.call("load", { html: "<!doctype html><title>Fixture</title>", width: 400, height: 280, dpr: 1, generation: 1 });
      await browser.call("evaluate", { script: `location.href='http://127.0.0.1:${server.port}/';null` });
      await waitFor(() => browser.call("evaluate", { script: "window.ready" }), value => value === true);
      await browser.call("focus", { focused: true }); await click(browser);
      await requestedResponse.promise;
      const first = await requested(browser, 1, false), path = join(directory, "early.csv");
      expect(resultSchema.parse(await browser.call("download_save", { downloadId: first.id, path })).download.status).toBe("in_progress");
      await expect(browser.call("download_save", { downloadId: first.id, path: join(directory, "late.csv") })).rejects.toMatchObject({ code: "DOWNLOAD_DECIDED" });
      response.resolve(new Response(payload, { headers: { "Content-Type": "text/csv", "Content-Disposition": "attachment; filename=late-name.csv", "Content-Length": String(payload.length) } }));
      expect(await terminal(browser, first.id)).toMatchObject({ status: "finished", destination: path });
      expect(await readFile(path)).toEqual(payload);
      expect(await readdir(downloads)).toEqual([]);
      const emitted = browser.events.map(value => eventSchema.safeParse(value)).flatMap(value => value.success ? [value.data.download] : []);
      const decision = emitted.findIndex(value => value.id === first.id && value.status === "in_progress");
      expect(decision).toBeGreaterThanOrEqual(0);
      expect(emitted.slice(decision).some(value => value.id === first.id && value.status === "requested")).toBe(false);
      response = Promise.withResolvers<Response>();
      await click(browser);
      const second = await requested(browser, 2, false), raced = join(directory, "raced.csv");
      await browser.call("download_save", { downloadId: second.id, path: raced });
      await writeFile(raced, "created after the save decision");
      response.resolve(new Response(payload, { headers: { "Content-Type": "text/csv", "Content-Length": String(payload.length) } }));
      expect(await terminal(browser, second.id)).toMatchObject({ status: "failed", destination: raced, error: expect.any(String) });
      expect(await readFile(raced, "utf8")).toBe("created after the save decision");
      expect(await staging(directory)).toEqual([]);
      expect(browser.errors).toEqual([]);
      expect(await browser.finish()).toBe(0);
    });
  } finally { response.resolve(new Response("")); await server.stop(true); }
}, 20_000);

test.skipIf(!available)("pruning cancelled history cannot orphan a live download when cancel and close share an input batch", async () => {
  let cancelled = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    return new Response(new ReadableStream<Uint8Array>({ async pull(controller) {
      await Bun.sleep(20); controller.enqueue(new Uint8Array(4096));
    }, cancel() { cancelled = true; } }), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=oldest.bin" } });
  } });
  try {
    await isolatedBrowser(async (browser, directory, downloads) => {
      const body = `<!doctype html><style>body{margin:0}a,button{position:absolute;left:10px;width:160px;height:50px}a{top:10px}button{top:80px}</style><a href="http://127.0.0.1:${server.port}/slow" download>Slow</a><button id="fast">Fast</button><script>let count=0;fast.onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['done']));a.download='fast-'+(++count)+'.txt';a.click()};parent.postMessage({ready:true},'*')</script>`;
      await loadDownloadPage(browser, body); await click(browser);
      const first = await requested(browser, 1), destination = join(directory, "oldest.bin");
      await browser.call("download_save", { downloadId: first.id, path: destination });
      await waitFor(() => records(browser), values => values[0]!.receivedBytes > 0);
      for (let index = 0; index < 64; index++) {
        await click(browser, 70, 105);
        const next = await requested(browser, index + 2);
        await browser.call("download_save", { downloadId: next.id, path: join(directory, `fast-${index}.txt`) });
        await terminal(browser, next.id);
      }
      expect((await records(browser)).filter(value => value.status === "finished")).toHaveLength(64);
      expect(await staging(directory)).toHaveLength(1);
      browser.autoAck(false);
      await browser.call("download_list");
      browser.write(`${JSON.stringify({ id: "batch-cancel", method: "download_cancel", params: { downloadId: first.id } })}\n${JSON.stringify({ id: "batch-close", method: "close", params: {} })}`);
      expect(await browser.finish()).toBe(0);
      await waitFor(async () => cancelled, value => value);
      expect(await staging(directory)).toEqual([]);
      expect(await Bun.file(destination).exists()).toBe(false);
      expect(await readdir(downloads)).toEqual([]);
      expect(await readFile(join(directory, "fast-63.txt"), "utf8")).toBe("done");
      expect(browser.errors).toEqual([]);
    });
  } finally { await server.stop(true); }
}, 20_000);
