import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { MERMAID_TO_EXCALIDRAW_CONFIG } from "@excalidraw/excalidraw/mermaid";
import { z } from "zod";
import { parseDocument } from "./files";
import { EngineError, elementFieldsSchema } from "./protocol";
import { convertToExcalidrawElements, nativeFontFiles, renderEnvironment, type ExcalidrawElementSkeleton } from "./upstream";
import { chromiumExecutable } from "./chromium";

const MAX_SOURCE = 50_000;
const OUTPUT_LIMIT = 16 * 1024 * 1024;
// Source skeleton arrows can have signed dimensions before normalization.
const skeletonSchema = elementFieldsSchema.extend({ width: z.number().finite().optional(), height: z.number().finite().optional() });
let bundle: Promise<string> | undefined;

async function parserBundle() {
  const result = await Bun.build({
    entrypoints: [Bun.resolveSync("@excalidraw/mermaid-to-excalidraw", import.meta.dir)],
    target: "browser", format: "esm", minify: true, splitting: false,
  });
  if (!result.success) throw new AggregateError(result.logs, "Cannot bundle the installed Mermaid parser");
  const script = result.outputs.find(output => output.kind === "entry-point");
  if (!script || result.outputs.length !== 1) throw new Error("Mermaid parser must bundle into one local script");
  return script.text();
}

async function boundedOutput(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString("utf8");
      length += value.byteLength;
      if (length > limit) throw new EngineError("MERMAID_OUTPUT_TOO_LARGE", "Mermaid layout exceeded its output limit");
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

/** Chromium supplies the pinned parser's DOM APIs for this one-shot import.
 * Pages come from a loopback server because sandboxed Chromium packages such as Ubuntu's snap cannot read /tmp or hidden directories. */
export async function parseMermaidElements(definition: string, options: { fontSize?: number } = {}) {
  if (!definition.trim() || definition.length > MAX_SOURCE) throw new EngineError("INVALID_PARAMS", `Mermaid definition must contain 1 to ${MAX_SOURCE} characters`);
  const fontSize = z.number().finite().min(4).max(200).parse(options.fontSize ?? 20);
  const chromium = chromiumExecutable();
  if (!chromium) throw new EngineError("MERMAID_HOST_UNAVAILABLE", "Mermaid import requires an installed Chromium executable");
  const font = nativeFontFiles.get("Excalifont");
  if (!font) throw new Error("The native font catalog has no Excalifont");
  bundle ??= parserBundle().catch(error => { bundle = undefined; throw error; });
  const parserScript = await bundle;
  const runner = `import {parseMermaidToExcalidraw} from './parser.mjs';
      const finish = (value) => { const result = document.createElement('pre'); result.id = 'cutboard-result'; result.textContent = JSON.stringify(value); document.body.replaceChildren(result); };
      try { const font = new FontFace('Excalifont', 'url("./excalifont")'); await font.load(); document.fonts.add(font); await document.fonts.ready;
        const result = await parseMermaidToExcalidraw(${JSON.stringify(definition)}, {...${JSON.stringify(MERMAID_TO_EXCALIDRAW_CONFIG)},maxEdges:500,maxTextSize:${MAX_SOURCE},themeVariables:{fontSize:${JSON.stringify(`${fontSize}px`)}}}); finish({ok:true,...result}); }
      catch(error) { finish({ok:false,error:String(error?.message ?? error)}); }`;
  const javascript = { "content-type": "text/javascript; charset=utf-8" };
  const token = randomUUID();
  const pages = new Map<string, () => Response>([
    ["index.html", () => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data: 'self'; connect-src 'none'; object-src 'none'; frame-src 'none';"></head><body><script type="module" src="./runner.mjs"></script></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } })],
    ["runner.mjs", () => new Response(runner, { headers: javascript })],
    ["parser.mjs", () => new Response(parserScript, { headers: javascript })],
    ["excalifont", () => new Response(Bun.file(font))],
  ]);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    const [, scope, name] = new URL(request.url).pathname.split("/");
    const page = scope === token && name ? pages.get(name) : undefined;
    return page ? page() : new Response(null, { status: 404 });
  } });
  const directory = await mkdtemp(join(tmpdir(), "cutboard-mermaid-")).catch(error => { server.stop(true); throw error; });
  try {
    const child = Bun.spawn([
      chromium, "--headless", "--disable-gpu", "--no-first-run", "--disable-extensions", "--disable-sync",
      "--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--mute-audio",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", `--user-data-dir=${join(directory, "profile")}`,
      "--dump-dom", "--virtual-time-budget=5000", `http://127.0.0.1:${server.port}/${token}/index.html`,
    ], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 15_000);
    let output: string;
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        boundedOutput(child.stdout, OUTPUT_LIMIT), boundedOutput(child.stderr, 256 * 1024), child.exited,
      ]).catch(error => { child.kill("SIGKILL"); throw error; });
      if (timedOut) throw new EngineError("MERMAID_TIMEOUT", `Chromium startup or layout exceeded 15 seconds after the local parser was bundled. ${stderr.trim().slice(0, 4000)}`.trim());
      if (exitCode !== 0) throw new EngineError("MERMAID_HOST_FAILED", `Chromium layout failed: ${stderr.trim().slice(0, 4000)}`);
      output = stdout;
    } finally { clearTimeout(timer); }
    const { document } = parseHTML(output);
    const text = document.getElementById("cutboard-result")?.textContent;
    if (!text) throw new EngineError("MERMAID_LAYOUT_FAILED", "Mermaid layout did not produce a result");
    const response = z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), elements: z.array(skeletonSchema).max(10_000), files: z.record(z.string(), z.unknown()).default({}) }),
      z.object({ ok: z.literal(false), error: z.string() }),
    ]).parse(JSON.parse(text));
    if (!response.ok) throw new EngineError("MERMAID_PARSE_FAILED", response.error);
    const elements = convertToExcalidrawElements(response.elements as ExcalidrawElementSkeleton[], { regenerateIds: true, renderEnvironment: renderEnvironment() });
    const files = z.record(z.string(), z.object({ created: z.number().finite().default(Date.now) }).passthrough()).parse(response.files);
    const scene = parseDocument({ type: "excalidraw", elements, files });
    return { elements: scene.elements, files: scene.files, editable: scene.elements.some(element => element.type !== "image") };
  } finally {
    server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}
