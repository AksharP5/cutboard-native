import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { available, withBrowser } from "../tests/fixtures/browser/client";

const mode = Bun.argv[2] ?? "compact";
if (mode !== "full" && mode !== "compact") throw new Error("Mode must be full or compact");
if (!available) throw new Error("Requires DISPLAY and Python GI/WebKitGTK; run with xvfb-run -a");
const counts = Bun.argv.slice(3).map(Number);
if (counts.some(count => !Number.isInteger(count) || count < 1 || count > 10_000)) throw new Error("Row counts must be integers between 1 and 10000");
const page = await Bun.file(process.env.CUTBOARD_EMBED_BENCH_PAGE ?? new URL("../assets/browser-page.html", import.meta.url)).text();
const warmup = 10, samples = 60;
for (const count of counts.length ? counts : [16, 5000]) {
  const rows = Array.from({ length: count }, (_, index) => `<tr><td>Order ${index}</td><td>Local report item ${index}</td><td>Ready for review</td><td>${index * 17}</td></tr>`).join("");
  const html = `<!doctype html><meta charset=utf-8><style>body{font:14px sans-serif;margin:0}input{height:30px}table{border-collapse:collapse}td{padding:4px 8px}</style><input value=retained><table>${rows}</table><script>parent.postMessage({ready:true},'*')</script>`;
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [{ id: "page", type: "iframe", x: 30, y: 40, width: 500, height: 350, customData: { generationData: { status: "done", html } } }] }));
  try {
    await store.execute("set_viewport", { width: 720, height: 500, scrollX: 0, scrollY: 0 });
    const snapshot = await store.snapshot();
    if (!snapshot.ui || snapshot.ui.embeds.length !== 1) throw new Error("Missing embed plan");
    const initial = snapshot.ui.embeds[0]!;
    const scripts = Array.from({ length: warmup + samples }, (_, index) => {
      const plan = { ...initial, x: 30 + index % 30, y: 40 - index % 30 };
      const { resolution: _resolution, ...layout } = plan;
      return `window.cutboardEmbeds.update(${JSON.stringify([mode === "full" ? plan : layout])},null)`;
    });
    await withBrowser(async host => {
      await host.call("load", { html: page, width: 720, height: 500, dpr: 1, generation: 1 });
      await host.call("evaluate", { script: `window.reportReady=false;addEventListener('message',e=>{if(e.data?.ready)reportReady=true});window.cutboardEmbeds.update(${JSON.stringify([initial])},null)` });
      for (let attempt = 0; ; attempt++) {
        if (await host.call("evaluate", { script: "reportReady" })) break;
        if (attempt >= 200) throw new Error("Report iframe did not load");
        await Bun.sleep(20);
      }
      const elapsed: number[] = [];
      for (let index = 0; index < scripts.length; index++) {
        const start = performance.now();
        await host.call("evaluate", { script: scripts[index] });
        if (index >= warmup) elapsed.push(performance.now() - start);
      }
      if (host.errors.length) throw new Error(JSON.stringify(host.errors));
      if (await host.finish() !== 0) throw new Error("Browser did not exit cleanly");
      console.log(JSON.stringify({
        scope: "Bun client to real Python/WebKit evaluate roundtrip, including request encoding and page update; excludes fixture/script construction, browser startup and explicit frame waits",
        mode, rows: count, htmlBytes: Buffer.byteLength(html), warmup,
        measuredScriptBytes: scripts.slice(warmup).reduce((bytes, script) => bytes + Buffer.byteLength(script), 0), samplesMs: elapsed,
      }));
    });
  } finally { store.dispose(); }
}
process.exit(0);
