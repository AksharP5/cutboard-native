import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

/** Existing local layout host used by Mermaid import and browser reference tests. */
export function chromiumExecutable(): string | null {
  const folders = (process.env.PATH ?? "").split(delimiter);
  return ["chromium", "chromium-browser", "google-chrome"].flatMap(name => folders.map(folder => join(folder, name))).find(existsSync) ?? null;
}

export async function chromiumScratchDirectory(executable: string, prefix: string) {
  // Snap has a private /tmp and cannot read fixtures under hidden home directories.
  const base = executable.startsWith("/snap/bin/") ? join(homedir(), "snap", basename(executable), "common") : tmpdir();
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, prefix));
}

/** What Chromium needs in its environment to have only these system fonts, with widths that aren't whole pixels. */
export function onlyFonts(directory: string, systemFonts: string[]) {
  mkdirSync(join(directory, "fonts"));
  for (const path of systemFonts) symlinkSync(path, join(directory, "fonts", basename(path)));
  writeFileSync(join(directory, "fonts.conf"), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><dir>${join(directory, "fonts")}</dir><cachedir>${join(directory, "cache")}</cachedir>
<match target="pattern"><edit name="hinting"><bool>false</bool></edit><edit name="hintstyle"><const>hintnone</const></edit></match></fontconfig>`);
  return { FONTCONFIG_FILE: join(directory, "fonts.conf") };
}

export type Page = { send(method: string, params?: object): Promise<any>; evaluate<T = any>(expression: string): Promise<T>; on(method: string, heard: (params: any) => void): void };

/** Runs `use` with a page of a headless Chromium of its own, which it steers with the DevTools protocol. */
export async function withPage<T>(use: (page: Page) => Promise<T>, flags: string[] = [], systemFonts?: string[]): Promise<T> {
  const executable = chromiumExecutable();
  if (!executable) throw new Error("Chromium is not installed");
  const directory = mkdtempSync(join(tmpdir(), "chromium-page-"));
  const env = systemFonts ? { ...process.env, ...onlyFonts(directory, systemFonts) } : process.env;
  const browser = Bun.spawn([executable, "--headless=new", "--no-sandbox", "--disable-gpu", "--font-render-hinting=none", "--remote-debugging-port=0", `--user-data-dir=${join(directory, "profile")}`, ...flags, "about:blank"], { stdout: "ignore", stderr: "pipe", env });
  const stop = () => process.exit(1), clean = () => { browser.kill("SIGKILL"); rmSync(directory, { recursive: true, force: true }); };
  process.once("SIGTERM", stop).once("SIGINT", stop).once("exit", clean);
  try {
    let seen = "", port = "";
    for await (const chunk of browser.stderr) {
      seen += new TextDecoder().decode(chunk);
      port = seen.match(/ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ?? "";
      if (port) break;
    }
    if (!port) throw new Error(`Chromium did not start: ${seen.slice(0, 500)}`);
    const targets: { type: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(targets.find(({ type }) => type === "page")!.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    const waiting = new Map<number, (answer: any) => void>(), ears = new Map<string, (params: any) => void>();
    socket.onmessage = ({ data }) => {
      const answer = JSON.parse(String(data));
      if (answer.id) waiting.get(answer.id)?.(answer); else ears.get(answer.method)?.(answer.params);
    };
    let last = 0;
    const send = (method: string, params: object = {}) => new Promise<any>((done, fail) => {
      const id = ++last;
      const late = setTimeout(() => fail(new Error(`${method} got no answer: ${JSON.stringify(params).slice(0, 300)}`)), 60_000);
      waiting.set(id, ({ result, error }) => { clearTimeout(late); waiting.delete(id); if (error) fail(new Error(`${method}: ${error.message}`)); else done(result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression: string) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (exceptionDetails) throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}\nin ${expression.slice(0, 300)}`);
      return result.value;
    };
    await send("Page.enable");
    return await use({ send, evaluate, on: (method, heard) => ears.set(method, heard) });
  } finally {
    process.off("SIGTERM", stop).off("SIGINT", stop).off("exit", clean);
    browser.kill();
    await browser.exited;
    rmSync(directory, { recursive: true, force: true });
  }
}
