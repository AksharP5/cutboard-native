import { afterEach, expect, test } from "bun:test";
import { once } from "node:events";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { getLanguage, languages as sourceLanguages, t } from "@excalidraw/excalidraw/i18n";
import englishSource from "@excalidraw/excalidraw/locales/en.json";
import { actionManifest } from "../engine/actions";
import { watchCatalog } from "../engine/catalog";
import { DocumentStore } from "../engine/document";
import { LocaleStore, languages, loadLocale } from "../engine/locale";
import { EngineClient, projectRoot } from "../agent/client";

afterEach(() => loadLocale("en"));

test("locales use source eligibility, source translations and explicit English fallbacks", async () => {
  const french = await loadLocale("fr-FR");
  expect(languages).toEqual(sourceLanguages.filter(language => !language.code.startsWith("__test__")));
  expect(french.translations["labels.copy"]).toBe("Copier"); expect(t("labels.copy")).toBe("Copier");
  expect((await actionManifest()).find(action => action.name === "copy")!.label).toBe("Copier");
  expect(french.translations["labels.signUp"]).toBe("S'inscrire");
  expect(french.translations["toast.splitIntoTextElements"]).toBe(englishSource.toast.splitIntoTextElements);
  expect(french.fallbackKeys).toContain("toast.splitIntoTextElements");
  const values = new Map<string, number>();
  function count(source: unknown) {
    if (typeof source === "string") { values.set(source, (values.get(source) ?? 0) + 1); return; }
    if (source && typeof source === "object") Object.values(source).forEach(count);
  }
  count(englishSource);
  expect(Object.entries(french.englishKeys).filter(([english, key]) => values.get(english) !== 1 || typeof french.translations[key] !== "string")).toEqual([]);
  const ambiguous = [...values].find(([value, count]) => value && count > 1)![0]; expect(french.englishKeys).not.toHaveProperty(ambiguous);
  await expect(loadLocale("../../en")).rejects.toThrow("Unsupported language"); expect(getLanguage().code).toBe("fr-FR");
  const rtl = languages.find(language => language.rtl)!; expect((await loadLocale(rtl.code)).language.rtl).toBe(true);
  expect(typeof document).toBe("undefined");
});

test("language preference persists privately and notifies another preference reader", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-locale-")), store = new LocaleStore(directory);
  let close: (() => void) | undefined;
  try {
    const changed = Promise.withResolvers<string>();
    const observer = await store.watch(revision => changed.resolve(revision), error => changed.reject(error)); close = observer.close;
    const data = await store.set("fr-FR");
    const timer = setTimeout(() => changed.reject(new Error("Language preference update did not arrive.")), 3000);
    try { expect(await changed.promise).toBe(data.localeRevision); } finally { clearTimeout(timer); }
    expect((await new LocaleStore(directory).activate()).language.code).toBe("fr-FR");
    expect((await lstat(directory)).mode & 0o777).toBe(0o700); expect((await lstat(store.path)).mode & 0o777).toBe(0o600);
    const before = await readFile(store.path, "utf8"); await expect(store.set("unknown-language")).rejects.toThrow("Unsupported language"); expect(await readFile(store.path, "utf8")).toBe(before);
    await writeFile(store.path, JSON.stringify({ language: "old-removed-language", anotherPreference: 7 }));
    const fallback = await store.activate(); expect(fallback.language.code).toBe("en"); expect(fallback.warnings[0]).toContain("unavailable");
    await store.set("fr-FR"); expect(JSON.parse(await readFile(store.path, "utf8")).anotherPreference).toBe(7);
  } finally { close?.(); await rm(directory, { recursive: true, force: true }); }
});

test("catalog changes during the initial scan are delivered after initialization without polling", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-catalog-init-"));
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), changed = Promise.withResolvers<string>();
  let revision = "before", first = true, close: (() => void) | undefined;
  try {
    const watching = watchCatalog({
      directory, accepts: name => name === "language.json",
      fingerprint: async () => { const captured = revision; if (first) { first = false; started.resolve(); await resume.promise; } return captured; },
      onChange: revision => changed.resolve(revision), onError: error => changed.reject(error),
    });
    await started.promise; revision = "after"; await writeFile(join(directory, "language.json"), "{}"); await Bun.sleep(50); resume.resolve();
    const observer = await watching; close = observer.close; expect(observer.revision).toBe("before");
    const timer = setTimeout(() => changed.reject(new Error("Initial catalog change was lost.")), 3000);
    try { expect(await changed.promise).toBe("after"); } finally { clearTimeout(timer); }
  } finally { resume.resolve(); close?.(); await rm(directory, { recursive: true, force: true }); }
});

test("changing application language never enters scene persistence or content undo", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-locale-document-"));
  try {
    const file = join(directory, "drawing.excalidraw"), locale = new LocaleStore(join(directory, "preferences"));
    const writer = new DocumentStore(); await writer.execute("create_elements", { elements: [{ id: "box", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] }); await writer.execute("save", { path: file });
    const store = await DocumentStore.open(file, { locale });
    const before = JSON.stringify(store.document), state = await store.snapshot();
    const data = z.object({ language: z.object({ code: z.string() }), localeRevision: z.string() }).parse(await store.execute("set_language", { code: "fr-FR" }));
    expect(data.language.code).toBe("fr-FR"); expect(store.dirty).toBe(false); expect(JSON.stringify(store.document)).toBe(before);
    await store.execute("set_viewport", { zoom: 1.2 }); await store.execute("run_action", { name: "zoomIn" }); await store.execute("select", { ids: ["box"] });
    expect(store.dirty).toBe(false); expect((await store.snapshot()).canUndo).toBe(state.canUndo);
    await store.execute("create_elements", { elements: [{ type: "ellipse", x: 300, y: 0, width: 100, height: 80 }] }); await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(1); expect(store.ui.localeRevision).toBe(data.localeRevision); expect(getLanguage().code).toBe("fr-FR");
    await store.execute("discard_changes"); expect(store.ui.localeRevision).toBe(data.localeRevision); expect(store.dirty).toBe(false);
    expect(await readFile(file, "utf8")).not.toContain("localeRevision"); expect(await readFile(file, "utf8")).not.toContain("fr-FR");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("live daemons switch source labels through a lightweight language update and retain the preference on restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-locale-daemons-"));
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const processes: ReturnType<typeof Bun.spawn>[] = [], clients: EngineClient[] = [];
  let subscription: ReturnType<typeof createConnection> | undefined;
  async function start(name: string, file: string) {
    const socket = join(directory, `${name}.sock`), child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { env: environment, stdout: "ignore", stderr: "pipe" });
    processes.push(child);
    for (let attempt = 0; attempt < 100; attempt++) {
      const client = await EngineClient.connect({ socket, file, start: false }).catch(() => undefined);
      if (client) { clients.push(client); return { client, child, socket }; }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text()); await Bun.sleep(25);
    }
    throw new Error("Locale test daemon did not start.");
  }
  try {
    const first = await start("first", join(directory, "first.excalidraw")), file = join(directory, "second.excalidraw"), second = await start("second", file);
    subscription = createConnection(second.socket); const lines = createInterface({ input: subscription })[Symbol.asyncIterator]();
    const next = () => new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No locale subscription update arrived.")), 5000);
      void lines.next().then(line => { if (line.done) throw new Error("Locale subscription closed."); resolve(JSON.parse(line.value)); }).catch(reject).finally(() => clearTimeout(timer));
    });
    await once(subscription, "connect"); subscription.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    const initial = z.object({ result: z.object({ ui: z.object({ localeRevision: z.string() }) }) }).parse(await next()).result;
    await first.client.call("set_language", { code: "fr-FR" });
    const update = z.object({ event: z.literal("patch"), patch: z.object({
      ui: z.object({ localeRevision: z.string() }), dirty: z.boolean(), canUndo: z.boolean(),
      document: z.object({ elements: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }) }), layers: z.object({ upsert: z.array(z.unknown()), removed: z.array(z.string()) }),
    }) }).parse(await next()).patch;
    expect(update.ui.localeRevision).not.toBe(initial.ui.localeRevision); expect(update.dirty).toBe(false); expect(update.canUndo).toBe(false);
    expect(update.document.elements).toEqual({ upsert: [], removed: [] }); expect(update.layers).toEqual({ upsert: [], removed: [] });
    const data = z.object({ language: z.object({ code: z.string() }), translations: z.record(z.string(), z.string()) }).parse(await second.client.call("get_locales"));
    expect(data.language.code).toBe("fr-FR"); expect(data.translations["labels.copy"]).toBe("Copier");
    const actions = z.object({ actions: z.array(z.object({ name: z.string(), label: z.string() })) }).parse(await second.client.call("get_actions")); expect(actions.actions.find(action => action.name === "copy")!.label).toBe("Copier");
    subscription.destroy(); second.client.close(); second.child.kill(); await second.child.exited;
    const restarted = await start("restarted", file);
    expect(z.object({ language: z.object({ code: z.string() }) }).parse(await restarted.client.call("get_locales")).language.code).toBe("fr-FR");
    expect(z.object({ dirty: z.boolean(), canUndo: z.boolean() }).parse(await restarted.client.call("get_state"))).toMatchObject({ dirty: false, canUndo: false });
  } finally {
    subscription?.destroy(); clients.forEach(client => client.close()); processes.forEach(child => { if (child.exitCode === null) child.kill(); });
    await Promise.all(processes.map(child => child.exited)); await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
