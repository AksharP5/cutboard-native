import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const runtimeIdentitySchema = z.object({
  protocol: z.number().int().positive(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type RuntimeIdentity = z.infer<typeof runtimeIdentitySchema>;

const root = fileURLToPath(new URL("../", import.meta.url));
const protocol = 1;
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"]);
const excludedDirectories = new Set(["tests", "__tests__", "__snapshots__", "node_modules", "dist"]);
const packageSchema = z.object({ patchedDependencies: z.record(z.string(), z.string().min(1).refine(
  path => !path.includes("\0") && !isAbsolute(path) && path.split("/").every(part => part !== "" && part !== "." && part !== ".."),
  "Expected a relative dependency patch path",
)).default({}) });

export function dependencyPatchPaths(directory: string) {
  const config = packageSchema.parse(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")));
  return [...new Set(Object.values(config.patchedDependencies))].sort();
}

/** Actual runtime source and font bytes, including dirty/untracked source files.
 * Dependencies use bun.lock and declared patch bytes; node_modules, tests, docs, Rust and browser assets
 * are outside this engine identity. No Git metadata or generated timestamps.
 */
export function runtimeInputs(directory = root) {
  const files = ["package.json", "bun.lock", "tsconfig.json", ...dependencyPatchPaths(directory)];
  const directories: string[] = [];
  const walk = (path: string, accepts: (name: string) => boolean) => {
    directories.push(path);
    for (const entry of readdirSync(join(directory, path), { withFileTypes: true })) {
      if (entry.isDirectory() && !excludedDirectories.has(entry.name)) walk(`${path}/${entry.name}`, accepts);
      if (entry.isFile() && accepts(entry.name)) files.push(`${path}/${entry.name}`);
    }
  };
  const source = (name: string) => sourceExtensions.has(extname(name)) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(name);
  walk("engine", source);
  walk("agent", source);
  walk("upstream/excalidraw/packages", source);
  walk("assets/fonts", name => name.endsWith(".ttf") || name === "catalog.json");
  walk("assets/catalog", name => name.endsWith(".json"));
  return { files: files.sort(), directories: directories.sort() };
}

export function fingerprintRuntime(directory = root, inputs = runtimeInputs(directory)): RuntimeIdentity {
  const hash = createHash("sha256").update(`cutboard-engine:${protocol}\0bun:${Bun.version}\0`);
  for (const path of inputs.files) {
    const bytes = readFileSync(join(directory, path));
    hash.update(`${path.length}:${path}:${bytes.length}:`).update(bytes);
  }
  return Object.freeze({ protocol, fingerprint: hash.digest("hex") });
}

const inputs = runtimeInputs();
// Capture once. An already loaded daemon must never claim newly edited code.
export const runtimeIdentity = fingerprintRuntime(root, inputs);

export function sameRuntimeIdentity(value: RuntimeIdentity, expected = runtimeIdentity) {
  return value.protocol === expected.protocol && value.fingerprint === expected.fingerprint;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (!args.length) console.log(JSON.stringify(runtimeIdentity));
  else if (args.length === 1 && args[0] === "--cargo") {
    console.log("cargo:rerun-if-env-changed=PATH");
    console.log(`cargo:rerun-if-changed=${process.execPath}`);
    for (const path of [...inputs.directories, ...inputs.files]) console.log(`cargo:rerun-if-changed=${path}`);
    console.log(`cargo:rustc-env=CUTBOARD_ENGINE_IDENTITY=${JSON.stringify(runtimeIdentity)}`);
  } else throw new Error("Usage: bun engine/runtime-identity.ts [--cargo]");
}
