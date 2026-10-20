import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const upstream = join(root, "upstream/excalidraw");

async function run(command: string[], cwd = upstream) {
  const process = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([
    process.exited, new Response(process.stdout).text(), new Response(process.stderr).text(),
  ]);
  if (status) throw new Error(`${command.join(" ")} failed (${status}): ${stderr.trim() || stdout.trim()}`);
  return stdout.trim();
}

const git = (...args: string[]) => run(["git", ...args]);
const mode = Bun.argv[2] ?? "check";
if (mode !== "check" && mode !== "update") throw new Error("Usage: bun run scripts/upstream.ts check | update [ref]");
const original = await git("rev-parse", "HEAD");
if (await git("status", "--porcelain")) throw new Error("The upstream submodule has changes. Preserve them before checking or updating the pin.");

await git("fetch", "--depth=100", "origin", "master");
const target = await git("rev-parse", "--verify", `${Bun.argv[3] ?? "origin/master"}^{commit}`);
const changed = original === target ? [] : (await git("diff", "--name-only", original, target)).split("\n").filter(Boolean);
const needsNativeReview = changed.filter((path) =>
  /^packages\/excalidraw\/(actions\/|components\/App|types\.ts|renderer\/|scene\/|appState\.ts)/.test(path)
  || /^packages\/(element|common)\/src\/(types|constants|transform|binding|resize|text|render|shape)/.test(path));
console.log(JSON.stringify({ pinned: original, latest: target, changedFiles: changed.length,
  nativeReviewRequired: needsNativeReview, updateAvailable: original !== target }, null, 2));

if (mode === "update" && target !== original) {
  await git("checkout", "--detach", target);
  try {
    await run(["bun", "run", "scripts/generate-assets.ts"], root);
    await run(["bun", "run", "typecheck"], root);
    // The pin advances only when the native adapter still imports and renders
    // real scenes. New interaction features still need human review above.
    const result = await run(["bun", "test", "tests/upstream.test.ts", "tests/engine.test.ts", "tests/agent.test.ts"], root);
    if (result) console.log(result);
    console.log(`Upstream pin updated to ${target}. Review native changes and commit the submodule pointer.`);
  } catch (error) {
    await git("checkout", "--detach", original);
    await run(["bun", "run", "scripts/generate-assets.ts"], root);
    throw new Error(`Compatibility checks failed; restored upstream pin ${original}`, { cause: error });
  }
}
