import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { EngineClient, projectRoot } from "../agent/client";
import { appPreferences } from "../engine/preferences";
import { getDefaultAppState } from "../engine/upstream";

const stateSchema = z.object({
  ui: z.object({ theme: z.enum(["light", "dark"]), style: z.record(z.string(), z.unknown()), fontTopPicks: z.object({ picks: z.array(z.number()), customized: z.boolean() }) }),
  dirty: z.boolean(), canUndo: z.boolean(), canRedo: z.boolean(), persistenceError: z.string().nullable(),
  document: z.object({ elements: z.array(z.object({ id: z.string(), isDeleted: z.boolean() }).passthrough()) }),
});
const state = async (client: EngineClient) => stateSchema.parse(await client.call("get_state"));
async function until(client: EngineClient, predicate: (value: z.infer<typeof stateSchema>) => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await state(client);
    if (predicate(value)) return value;
    await Bun.sleep(25);
  }
  throw new Error("A drawing preference update did not arrive.");
}

async function fixture(run: (value: {
  directory: string; preferenceRoot: string; preferencePath: string; environment: Record<string, string>;
  start: (name: string, file?: string) => Promise<{ client: EngineClient; stop: () => Promise<void> }>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-preferences-"));
  const preferenceRoot = join(directory, "data/cutboard-native/preferences"), preferencePath = join(preferenceRoot, "app-state.json");
  const environment = { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), XDG_DATA_HOME: join(directory, "data"), XDG_STATE_HOME: join(directory, "state"), XDG_RUNTIME_DIR: join(directory, "run") };
  const processes: ReturnType<typeof Bun.spawn>[] = [], clients: EngineClient[] = [];
  async function start(name: string, file = join(directory, `${name}.excalidraw`)) {
    const socket = join(directory, `${name}.sock`);
    const child = Bun.spawn([process.execPath, join(projectRoot, "engine/server.ts"), "--socket", socket, "--file", file], { cwd: directory, env: environment, stdout: "ignore", stderr: "pipe" });
    processes.push(child);
    for (let attempt = 0; attempt < 100; attempt++) {
      const client = await EngineClient.connect({ socket, file, start: false }).catch(() => null);
      if (client) {
        clients.push(client);
        return { client, stop: async () => { client.close(); child.kill(); await child.exited; } };
      }
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text());
      await Bun.sleep(25);
    }
    throw new Error("Preference test daemon did not start.");
  }
  try { await run({ directory, preferenceRoot, preferencePath, environment, start }); }
  finally {
    clients.forEach(client => client.close()); processes.forEach(child => { if (child.exitCode === null) child.kill(); });
    await Promise.all(processes.map(child => child.exited));
    await chmod(preferenceRoot, 0o700).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
}

test("source preference projection excludes drawing identity, navigation and selections; in-memory editing never persists it", async () => {
  const projected = appPreferences({ ...getDefaultAppState(), theme: "dark", name: "private drawing", selectedElementIds: { secret: true }, scrollX: 700 });
  expect(projected.theme).toBe("dark"); expect(projected.currentItemFontSize).toBe(20);
  expect(Object.keys(projected).every(key => key === "theme" || key === "fontTopPicks" || key.startsWith("currentItem"))).toBe(true);
  await fixture(async ({ environment, preferencePath }) => {
    const code = `import {DocumentStore} from ${JSON.stringify(join(projectRoot, "engine/document.ts"))}; const store=new DocumentStore(); await store.execute("set_viewport",{theme:"dark"}); await store.execute("set_style",{ids:[],style:{strokeColor:"#e03131",fontSize:32}}); if(await Bun.file(${JSON.stringify(preferencePath)}).exists()) throw new Error("In-memory editing wrote preferences");`;
    const child = Bun.spawn([process.execPath, "-e", code], { env: environment, stdout: "ignore", stderr: "pipe" });
    const [status, errors] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(errors).toBe(""); expect(status).toBe(0);
  });
});

test("two drawing daemons merge defaults, synchronize source actions and retain theme/style across restart without content history", async () => {
  await fixture(async ({ directory, preferenceRoot, preferencePath, start }) => {
    await mkdir(preferenceRoot, { recursive: true, mode: 0o700 });
    await writeFile(preferencePath, JSON.stringify({ version: 1, nativeExtra: "preserve", appState: { futurePreference: { enabled: true } } }), { mode: 0o600 });
    const file = join(directory, "first.excalidraw"), first = await start("first", file), second = await start("second");
    await first.client.call("create_elements", { elements: [{ id: "original", type: "rectangle", x: 0, y: 0, width: 80, height: 60, customData: { retained: "private drawing content" } }] });
    await first.client.call("select", { ids: [] }); await first.client.call("save"); await second.client.call("save");
    const before = await state(first.client), body = await readFile(file, "utf8");
    await Promise.all([
      first.client.call("set_viewport", { theme: "dark" }),
      second.client.call("set_style", { ids: [], style: { strokeColor: "#e03131", fontSize: 32, arrowType: "elbow", startArrowhead: "circle", endArrowhead: null } }),
    ]);
    for (const client of [first.client, second.client]) {
      const value = await until(client, value => value.ui.theme === "dark" && value.ui.style.strokeColor === "#e03131" && value.ui.style.fontSize === 32);
      expect(value.dirty).toBe(false); expect(value.ui.style).toMatchObject({ arrowType: "elbow", startArrowhead: "circle", endArrowhead: null });
    }
    expect((await state(first.client)).canUndo).toBe(before.canUndo); expect((await state(first.client)).canRedo).toBe(before.canRedo);
    await first.client.call("run_action", { name: "changeOpacity", data: 73 });
    await until(second.client, value => value.ui.style.opacity === 73);
    expect((await state(first.client)).dirty).toBe(false); expect((await state(first.client)).canUndo).toBe(before.canUndo);
    const saved = await readFile(preferencePath, "utf8"), inode = (await lstat(preferencePath)).ino;
    expect(JSON.parse(saved)).toMatchObject({ nativeExtra: "preserve", appState: { theme: "dark", currentItemFontSize: 32, currentItemOpacity: 73, currentItemEndArrowhead: null, futurePreference: { enabled: true } } });
    expect(saved).not.toContain("private drawing content"); expect(saved).not.toContain("original"); expect(saved).not.toContain(file);
    expect((await lstat(preferencePath)).mode & 0o777).toBe(0o600); expect((await lstat(preferenceRoot)).mode & 0o777).toBe(0o700);
    await expect(first.client.call("batch", { commands: [{ method: "set_style", params: { ids: [], style: { strokeColor: "#00ff00" } } }, { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 9 } }] } }] })).rejects.toThrow("Unknown element");
    expect(await readFile(preferencePath, "utf8")).toBe(saved);
    await first.client.call("create_elements", { elements: [{ id: "future", type: "rectangle", x: 200, y: 0, width: 80, height: 60 }] }); await first.client.call("undo");
    await first.client.call("ui.pointer", { phase: "move", x: 30, y: 40 }); await first.client.call("get_state");
    expect((await lstat(preferencePath)).ino).toBe(inode);
    await first.client.call("discard_changes"); expect((await state(first.client)).ui.style.fontSize).toBe(32); expect(await readFile(file, "utf8")).toBe(body);
    await first.stop(); const restarted = await start("restarted", file), fresh = await start("fresh");
    for (const client of [restarted.client, fresh.client]) {
      const value = await state(client); expect(value.ui.theme).toBe("dark"); expect(value.ui.style).toMatchObject({ strokeColor: "#e03131", fontSize: 32, opacity: 73, arrowType: "elbow", startArrowhead: "circle", endArrowhead: null });
      expect(value.dirty).toBe(false); expect(value.canUndo).toBe(false);
    }
  });
}, 30_000);

test("corrupt or unreadable preferences leave drawings usable and repair restores live synchronization", async () => {
  await fixture(async ({ preferenceRoot, preferencePath, start }) => {
    await mkdir(preferenceRoot, { recursive: true, mode: 0o700 }); await writeFile(preferencePath, "{broken", { mode: 0o600 });
    const engine = await start("corrupt");
    let value = await state(engine.client); expect(value.ui.theme).toBe("light"); expect(value.persistenceError).toContain("Drawing preferences");
    await engine.client.call("set_viewport", { theme: "dark" }); expect(await readFile(preferencePath, "utf8")).toBe("{broken");
    value = await state(engine.client); expect(value.ui.theme).toBe("dark"); expect(value.dirty).toBe(false);
    await writeFile(preferencePath, JSON.stringify({ version: 1, appState: { theme: "light" } }), { mode: 0o600 });
    await engine.client.call("set_viewport", { theme: "dark" });
    await until(engine.client, value => value.ui.theme === "dark" && value.persistenceError === null);
    await chmod(preferencePath, 0o644);
    await until(engine.client, value => value.persistenceError?.includes("private file") === true);
    await chmod(preferencePath, 0o600);
    await until(engine.client, value => value.persistenceError === null);
    await writeFile(preferencePath, JSON.stringify({ version: 1, appState: { currentItemEndArrowhead: "unknown-arrowhead" } }));
    await until(engine.client, value => value.persistenceError?.includes("currentItemEndArrowhead") === true);
    await writeFile(preferencePath, JSON.stringify({ version: 1, appState: { theme: "dark", currentItemStartArrowhead: null, currentItemEndArrowhead: "cardinality_zero_or_many" } }));
    const repaired = await until(engine.client, value => value.persistenceError === null && value.ui.style.endArrowhead === "cardinality_zero_or_many");
    expect(repaired.ui.style.startArrowhead).toBeNull();
    expect((await state(engine.client)).dirty).toBe(false); expect((await state(engine.client)).canUndo).toBe(false);
  });
}, 30_000);

test("failed preference writes retain committed drawing edits and retry only on an explicit preference operation", async () => {
  await fixture(async ({ preferenceRoot, preferencePath, start }) => {
    const engine = await start("write-failure"); await engine.client.call("set_viewport", { theme: "dark" });
    const saved = await readFile(preferencePath, "utf8"); await chmod(preferenceRoot, 0o500);
    await engine.client.call("create_elements", { elements: [{ id: "box", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] });
    await engine.client.call("set_style", { ids: ["box"], style: { strokeColor: "#00ff00" } });
    const failed = await state(engine.client); expect(failed.persistenceError).toContain("Drawing preferences"); expect(failed.document.elements.find(element => element.id === "box")?.strokeColor).toBe("#00ff00");
    expect(await readFile(preferencePath, "utf8")).toBe(saved);
    await engine.client.call("undo"); expect((await state(engine.client)).document.elements.find(element => element.id === "box")?.strokeColor).not.toBe("#00ff00");
    await chmod(preferenceRoot, 0o700); await engine.client.call("save");
    expect((await state(engine.client)).persistenceError).toContain("Drawing preferences"); expect(await readFile(preferencePath, "utf8")).toBe(saved);
    await engine.client.call("set_style", { ids: [], style: { strokeColor: "#00ff00" } });
    expect((await state(engine.client)).persistenceError).toBeNull(); expect(JSON.parse(await readFile(preferencePath, "utf8")).appState.currentItemStrokeColor).toBe("#00ff00");
    expect((await state(engine.client)).dirty).toBe(false);
  });
}, 30_000);


test("font top picks synchronize between daemons and restart without preview, content or preference churn", async () => {
  await fixture(async ({ directory, preferencePath, start }) => {
    const first = await start("picks-first"), second = await start("picks-second");
    await first.client.call("create_elements", { elements: [{ id: "text", type: "text", text: "Private text", x: 100, y: 100 }] });
    await first.client.call("select", { ids: ["text"] }); await first.client.call("save"); await second.client.call("save");
    const before = await state(first.client);
    await first.client.call("preview_font", { fontFamily: 6 });
    await second.client.call("set_font_top_picks", { fontFamilies: [7, 1] });
    const updated = await until(first.client, value => value.ui.fontTopPicks.picks.join() === "7,1,5");
    expect(updated.ui.fontTopPicks.customized).toBe(true);
    expect([updated.dirty, updated.canUndo, updated.canRedo]).toEqual([false, before.canUndo, before.canRedo]);
    expect(await first.client.call("get_state")).toMatchObject({ ui: { fontPreview: { fontFamily: 6 } } });
    const saved = await readFile(preferencePath, "utf8"), inode = (await lstat(preferencePath)).ino;
    expect(JSON.parse(saved).appState.fontTopPicks).toEqual([7, 1]); expect(saved).not.toContain("Private text");
    await first.client.call("set_font_top_picks", { fontFamilies: [7, 1] });
    await first.client.call("set_style", { ids: [], style: { opacity: updated.ui.style.opacity } });
    expect((await lstat(preferencePath)).ino).toBe(inode);
    await assert.rejects(first.client.call("set_font_top_picks", { fontFamilies: [9] }), { code: "INVALID_PARAMS" });
    expect(await readFile(preferencePath, "utf8")).toBe(saved);
    await first.stop();
    const restarted = await start("picks-restart", join(directory, "picks-first.excalidraw"));
    expect((await state(restarted.client)).ui.fontTopPicks).toEqual({ picks: [7, 1, 5], customized: true });
    await second.client.call("set_font_top_picks", { fontFamilies: [] });
    for (const client of [second.client, restarted.client]) {
      const reset = await until(client, value => !value.ui.fontTopPicks.customized);
      expect(reset.ui.fontTopPicks.picks).toEqual([5, 6, 8]); expect(reset.dirty).toBe(false);
    }
  });
}, 30_000);
