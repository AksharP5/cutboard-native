import { mkdir, mkdtemp, rm } from "node:fs/promises";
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

/** A page of a new headless Chromium, driven over its DevTools protocol. */
export async function chromiumPage(flags: string[] = []) {
  const executable = chromiumExecutable();
  if (!executable) throw new Error("Chromium is not installed");
  const profile = await chromiumScratchDirectory(executable, "chromium-page-");
  const browser = Bun.spawn([executable, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...flags, "about:blank"], { stdout: "ignore", stderr: "pipe" });
  const close = async () => {
    browser.kill();
    await browser.exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  };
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
    const send = (method: string, params: object = {}) => new Promise<any>((done, fail) => {
      const id = ++last;
      waiting.set(id, ({ result, error }) => { waiting.delete(id); if (error) fail(new Error(`${method}: ${error.message}`)); else done(result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    await send("Page.enable");
    const evaluate = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
    return { send, evaluate, close };
  }
  await close();
  throw new Error("Chromium did not start");
}
