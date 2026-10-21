import { createHash } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ARROW_TYPE, STROKE_WIDTH_KEYS } from "@excalidraw/common";
import { clearAppStateForLocalStorage, getDefaultAppState } from "@excalidraw/excalidraw/appState";
import type { AppState } from "./upstream";
import { elementFieldsSchema } from "./protocol";
import { watchCatalog } from "./catalog";
import { atomicWrite, withFileLock } from "./storage";
import { restoreFontTopPicks } from "./font-picker";

type PreferenceKey = Extract<keyof AppState, `currentItem${string}`> | "theme" | "fontTopPicks";
export type AppPreferences = Partial<Pick<AppState, PreferenceKey>>;
const keys = Object.keys(clearAppStateForLocalStorage(getDefaultAppState())).filter(key => key === "theme" || key === "fontTopPicks" || key.startsWith("currentItem"));
// Source exposes arrowhead types only as literal unions, not a runtime catalog.
const elementTypes = readFileSync(new URL("../upstream/excalidraw/packages/element/src/types.ts", import.meta.url), "utf8");
const arrowheads = ["Arrowhead", "CardinalityArrowhead"].flatMap(name => {
  const union = elementTypes.split(`export type ${name} =`)[1]?.split(";")[0];
  if (!union || union.replace(/"[^"]+"|\||\s|CardinalityArrowhead/g, "")) throw new Error(`Upstream ${name} is no longer a supported literal union.`);
  return [...union.matchAll(/"([^"]+)"/g)].map(match => match[1]!);
});
const arrowheadSchema = z.enum(arrowheads).nullable();
const special: Record<string, z.ZodType> = {
  theme: z.enum(["light", "dark"]),
  fontTopPicks: z.unknown().transform(restoreFontTopPicks),
  currentItemRoundness: z.enum(["round", "sharp"]),
  currentItemArrowType: z.enum(ARROW_TYPE),
  currentItemStrokeWidthKey: z.enum(STROKE_WIDTH_KEYS),
  currentItemStrokeVariability: z.enum(["variable", "constant"]),
  currentItemStartArrowhead: arrowheadSchema,
  currentItemEndArrowhead: arrowheadSchema,
  currentItemStickynoteStrokeColor: elementFieldsSchema.shape.strokeColor,
  currentItemStickynoteBackgroundColor: elementFieldsSchema.shape.backgroundColor,
};
const preferenceSchema = z.object(Object.fromEntries(keys.map(key => {
  const suffix = key.slice("currentItem".length), field = suffix[0]?.toLowerCase() + suffix.slice(1);
  const schema: unknown = special[key] ?? Reflect.get(elementFieldsSchema.shape, field);
  if (!(schema instanceof z.ZodType)) throw new Error(`Upstream added an unsupported drawing preference: ${key}`);
  return [key, schema.optional()];
})));
const fileSchema = z.object({ version: z.literal(1), appState: z.record(z.string(), z.unknown()) }).passthrough();
const fingerprint = (state: AppPreferences) => createHash("sha256").update(JSON.stringify(state)).digest("hex");

/** Only user defaults cross document boundaries; scene, selection and viewport data never do. */
export function appPreferences(state: Partial<AppState>): AppPreferences {
  const stored = clearAppStateForLocalStorage(state);
  return Object.fromEntries(Object.entries(stored).filter(([key]) => keys.includes(key))) as AppPreferences;
}

export function changedPreferences(before: AppPreferences, after: AppPreferences): AppPreferences {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => !isDeepStrictEqual(Reflect.get(before, key), value))) as AppPreferences;
}

export class PreferencesStore {
  readonly path: string;
  constructor(readonly root = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "cutboard-native/preferences")) {
    this.path = join(root, "app-state.json");
  }
  private async directory() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error(`Preferences directory must be private and owned by this user: ${this.root}`);
  }
  private async read() {
    await this.directory();
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    if (!file) return { version: 1 as const, appState: {} };
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 64 * 1024) throw new Error("Drawing preferences must be a private file of at most 64 KiB.");
      return fileSchema.parse(JSON.parse(await file.readFile("utf8")));
    } finally { await file.close(); }
  }
  async get() {
    const saved = await this.read(), appState = preferenceSchema.parse(saved.appState) as AppPreferences;
    return { appState, revision: fingerprint(appState) };
  }
  async update(patch: AppPreferences) {
    const changes = preferenceSchema.parse(patch);
    await this.directory();
    return withFileLock(this.path, async () => {
      const saved = await this.read();
      // Validate before writing so a corrupt existing file remains recoverable.
      const before = preferenceSchema.parse(saved.appState);
      const appState = preferenceSchema.parse({ ...before, ...changes }) as AppPreferences;
      if (fingerprint(before) !== fingerprint(appState)) {
        const body = JSON.stringify({ ...saved, appState: { ...saved.appState, ...appState } });
        if (Buffer.byteLength(body) > 64 * 1024) throw new Error("Drawing preferences exceed 64 KiB.");
        await atomicWrite(this.path, body);
      }
      return { appState, revision: fingerprint(appState) };
    });
  }
  async watch(onChange: (revision: string) => void, onError: (error: Error) => void) {
    await this.directory();
    return watchCatalog({
      directory: this.root, accepts: filename => filename === "app-state.json",
      // Keep watching a corrupt file: the owner surfaces the read error and can recover after repair.
      fingerprint: async () => this.get().then(state => state.revision).catch(error => { onError(error instanceof Error ? error : new Error(String(error))); return "unreadable"; }),
      onChange, onError,
    });
  }
}

export const sharedPreferencesStore = new PreferencesStore();
