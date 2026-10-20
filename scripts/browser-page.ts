import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = await Bun.build({ entrypoints: [`${root}/browser/page.ts`], target: "browser", minify: true });
if (!result.success || result.outputs.length !== 1) throw new Error(`Browser page build failed: ${result.logs.join("\n")}`);
const script = (await result.outputs[0]!.text()).replaceAll("</script", "<\\/script");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
.embed{position:absolute;transform-origin:top left;pointer-events:none}
.inner{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;border-radius:var(--radius)}
.outer{width:100%;height:100%}.content{transform-origin:top left}.content,.content>*{border-radius:var(--radius)}
iframe{display:block;width:100%;height:100%;border:0}
</style></head><body><script>${script}</script></body></html>\n`;
const output = Bun.file(`${root}/assets/browser-page.html`);
if (process.argv.includes("--check")) {
  if (!await output.exists() || await output.text() !== html) throw new Error("Browser page is stale. Run bun scripts/browser-page.ts");
} else await Bun.write(output, html);
