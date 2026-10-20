import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = await Bun.build({ entrypoints: [`${root}/browser/page.ts`], target: "browser", minify: true });
if (!result.success || result.outputs.length !== 1) throw new Error(`Browser page build failed: ${result.logs.join("\n")}`);
const script = (await result.outputs[0]!.text()).replaceAll("</script", "<\\/script");
const assistant = Buffer.from(await Bun.file(`${root}/upstream/excalidraw/packages/excalidraw/fonts/Assistant/Assistant-Regular.woff2`).arrayBuffer()).toString("base64");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
@font-face{font-family:Assistant;src:url(data:font/woff2;base64,${assistant}) format('woff2');font-weight:400;font-style:normal}
.embed{position:absolute;transform-origin:top left;pointer-events:none}
.inner{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;border-radius:var(--radius)}
.outer{width:100%;height:100%}.content{transform-origin:top left}.content,.content>*{border-radius:var(--radius)}
iframe{display:block;width:100%;height:100%;border:0}
.generation-overlay{pointer-events:none}
/* Pinned styles.scss generation status and Spinner.scss. */
.excalidraw__embeddable__generating{position:absolute;z-index:1;bottom:1rem;right:1rem;display:flex;align-items:center;gap:.5rem;padding:.375rem .75rem;border-radius:12px;background:rgba(0,0,0,.5);color:#fff;font-size:.875rem;font-family:Assistant;pointer-events:none}
.Spinner{display:flex;align-items:center;justify-content:center;--spinner-color:#fff;flex:0 0 auto;height:auto;margin:0}
.Spinner svg{animation:rotate 1.6s linear infinite;animation-delay:var(--spinner-delay);transform-origin:center center}
.Spinner circle{stroke:var(--spinner-color);animation:dash 1.6s linear 0s infinite;stroke-linecap:round}
@keyframes rotate{100%{transform:rotate(360deg)}}
@keyframes dash{0%{stroke-dasharray:1,300;stroke-dashoffset:0}50%{stroke-dasharray:150,300;stroke-dashoffset:-200}100%{stroke-dasharray:1,300;stroke-dashoffset:-280}}
</style></head><body><script>${script}</script></body></html>\n`;
const output = Bun.file(`${root}/assets/browser-page.html`);
if (process.argv.includes("--check")) {
  if (!await output.exists() || await output.text() !== html) throw new Error("Browser page is stale. Run bun scripts/browser-page.ts");
} else await Bun.write(output, html);
