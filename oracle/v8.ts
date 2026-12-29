/**
 * Runs suites in the engine people run Excalidraw in, because the last digit of `Math.sin` and its like is the engine's own:
 * `CUTBOARD_NODE=<node 27 or later> bun --tsconfig-override=oracle/tsconfig.json oracle/v8.ts geo shape`.
 *
 * Chrome computes these with LLVM's libc since V8 15.1. Node 26 and older still have fdlibm, and Bun has the C library.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const node = process.env.CUTBOARD_NODE ?? "node";
const probe = Bun.spawnSync([node, "-p", "process.versions.v8"]);
if (!probe.success) throw new Error(`Could not start ${node} (${probe.signalCode ?? probe.exitCode}). ${probe.stderr.toString().trim()}`);
const version = probe.stdout.toString().trim();
const [major = 0, minor = 0] = version.split(".").map(Number);
if (!(major * 100 + minor >= 1501)) throw new Error(`${node} reported V8 ${version || "(unknown)"}. Set CUTBOARD_NODE to Node 27 or later.`);

const countedIds: Bun.BunPlugin = {
  name: "counted-ids",
  setup: build => void build.onLoad({ filter: /node_modules\/nanoid\/.*\.js$/ }, () => ({ contents: "export const nanoid = () => globalThis.countedId()", loader: "js" })),
};
const out = mkdtempSync(join(tmpdir(), "oracle-v8-"));
try {
  const ends = await Promise.all(process.argv.slice(2).map(async (suite) => {
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, `${suite}.ts`)], target: "node", format: "esm", tsconfig: resolve(import.meta.dir, "tsconfig.json"),
      define: { "import.meta.dir": JSON.stringify(import.meta.dir), "import.meta.env": "process.env" },
      plugins: [...(suite === "mermaid" ? [countedIds] : []), { name: "font-paths", setup: build => void build.onLoad({ filter: /\.woff2$/ }, ({ path }) => ({ contents: `export default ${JSON.stringify(path)}`, loader: "js" })) }],
    });
    const path = join(out, `${suite}.mjs`);
    await Bun.write(path, built.outputs[0]!);
    return Bun.spawn([node, path], { stdout: "inherit", stderr: "inherit" }).exited;
  }));
  if (ends.some(Boolean)) throw new Error("a suite failed");
} finally {
  rmSync(out, { recursive: true, force: true });
}
