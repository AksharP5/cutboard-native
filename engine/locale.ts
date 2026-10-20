import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { z } from "zod";
import { defaultLang, languages as sourceLanguages, setLanguage, t } from "@excalidraw/excalidraw/i18n";
import type { TranslationKeys } from "@excalidraw/excalidraw/i18n";
import englishSource from "@excalidraw/excalidraw/locales/en.json";
import { watchCatalog } from "./catalog";
import { atomicWrite, withFileLock } from "./storage";
import { EngineError } from "./protocol";

export const languages = sourceLanguages.filter(language => !language.code.startsWith("__test__"));
const byCode = new Map(languages.map(language => [language.code, language]));
const preferences = z.object({ language: z.string().default(defaultLang.code) }).passthrough();
const revisionFor = (code: string) => createHash("sha256").update(code).digest("hex");

function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const result: Record<string, string> = {};
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof child === "string") result[path] = child;
    else Object.assign(result, flatten(child, path));
  }
  return result;
}

const english = flatten(englishSource);
const englishKeys: Record<string, string> = {};
const ambiguous = new Set<string>();
for (const [key, value] of Object.entries(english)) {
  if (!value || value.includes("{{") || ambiguous.has(value)) continue;
  if (englishKeys[value]) { delete englishKeys[value]; ambiguous.add(value); }
  else englishKeys[value] = key;
}

type LocaleData = {
  language: (typeof languages)[number]; languages: typeof languages;
  translations: Record<string, string>; englishKeys: typeof englishKeys; fallbackKeys: string[];
};
const cache = new Map<string, LocaleData>();
let localeQueue: Promise<void> = Promise.resolve();

/** The source translator is process-global. Serialize its async language load
 * so action labels, hints, and the native catalog describe one language. */
export function loadLocale(code: string): Promise<LocaleData> {
  const loading = localeQueue.then(async () => {
    const language = byCode.get(code);
    if (!language) throw new EngineError("INVALID_PARAMS", `Unsupported language: ${code}`);
    // Source setLanguage writes dir/lang synchronously before loading JSON.
    // Keep that document local to the call: unrelated libraries use the
    // presence of global document to decide whether to start browser code.
    const temporaryDocument = typeof document === "undefined";
    if (temporaryDocument) Reflect.set(globalThis, "document", parseHTML("<!doctype html><html><body></body></html>").document);
    let loading: Promise<void>;
    try { loading = setLanguage(language); }
    finally { if (temporaryDocument) Reflect.deleteProperty(globalThis, "document"); }
    await loading;
    const existing = cache.get(code);
    if (existing) return existing;
    const translated = flatten(await Bun.file(new URL(`../upstream/excalidraw/packages/excalidraw/locales/${code}.json`, import.meta.url)).json());
    const data = {
      language, languages, englishKeys,
      translations: Object.fromEntries(Object.keys(english).map(key => [key, t(key as TranslationKeys)])),
      fallbackKeys: Object.keys(english).filter(key => !translated[key]),
    };
    cache.set(code, data);
    return data;
  });
  localeQueue = loading.then(() => {}, () => {});
  return loading;
}

/** App language is a private user preference, never scene metadata. */
export class LocaleStore {
  readonly path: string;
  constructor(readonly root = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "cutboard-native/preferences")) {
    this.path = join(root, "language.json");
  }
  private async directory() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await lstat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077) throw new Error(`Preferences directory must be owned by this user with mode 0700: ${this.root}`);
  }
  private async read() {
    await this.directory();
    const file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    if (!file) return preferences.parse({});
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== process.getuid?.() || info.mode & 0o077 || info.size > 64 * 1024) throw new Error("Language preferences must be a private file of at most 64 KiB.");
      return preferences.parse(JSON.parse(await file.readFile("utf8")));
    } finally { await file.close(); }
  }
  async get() {
    const saved = await this.read(), language = byCode.get(saved.language) ?? defaultLang;
    return { code: language.code, localeRevision: revisionFor(language.code), warnings: byCode.has(saved.language) ? [] : [`Saved language ${saved.language} is unavailable in this upstream version. Using English.`] };
  }
  async activate() {
    const { code, ...state } = await this.get();
    return { ...await loadLocale(code), ...state };
  }
  async set(code: string) {
    if (!byCode.has(code)) throw new EngineError("INVALID_PARAMS", `Unsupported language: ${code}`);
    await this.directory();
    await withFileLock(this.path, async () => {
      const saved = await this.read();
      if (saved.language !== code) await atomicWrite(this.path, JSON.stringify({ ...saved, language: code }));
    });
    return this.activate();
  }
  async watch(onChange: (revision: string) => void, onError: (error: Error) => void) {
    await this.directory();
    return watchCatalog({ directory: this.root, accepts: filename => filename === "language.json", fingerprint: async () => (await this.get()).localeRevision, onChange, onError });
  }
}

export const sharedLocaleStore = new LocaleStore();
