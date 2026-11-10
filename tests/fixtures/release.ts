import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function releaseWorkspace(name = "cutboard-release-") {
  const directory = await mkdtemp(join(tmpdir(), name));
  const owner = await lstat(directory);
  const cleanup = async () => {
    const current = await lstat(directory);
    if (!current.isDirectory() || current.dev !== owner.dev || current.ino !== owner.ino) throw new Error(`Refusing to clean a replaced release workspace: ${directory}`);
    const writable = async (path: string) => {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
      await chmod(path, 0o700);
      for (const entry of await readdir(path)) await writable(join(path, entry));
    };
    await writable(directory);
    await rm(directory, { recursive: true });
  };
  return { directory, cleanup };
}

export async function releaseFixture(name = "cutboard-release-") {
  const { directory, cleanup } = await releaseWorkspace(name);
  const sourceRoot = join(directory, "source tree"), releasesRoot = join(directory, "releases");
  const identity = { protocol: 1, fingerprint: createHash("sha256").update("engine fixture").digest("hex") };
  const nativePath = join(sourceRoot, "target/release/cutboard-native");
  const write = async (path: string, text: string, executable = false) => {
    const target = join(sourceRoot, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text, { mode: executable ? 0o700 : 0o600 });
    await chmod(target, executable ? 0o700 : 0o600);
  };
  for (const path of ["engine", "agent", "upstream/excalidraw/packages", "node_modules/dependency", "assets", "browser"]) {
    await mkdir(join(sourceRoot, path), { recursive: true });
  }
  await write("package.json", '{"type":"module"}\n');
  await write("bun.lock", "fixture lock\n");
  await write("tsconfig.json", "{}\n");
  for (const path of ["LICENSE", "LICENSE-APACHE", "THIRD_PARTY_NOTICES.md", "vendor/GPUI.md", "upstream/excalidraw/LICENSE"]) await write(path, `${path} fixture\n`);
  await write("engine/payload.txt", "engine fixture");
  await write("engine/runtime-identity.ts", `import {createHash} from 'node:crypto'; import {readFileSync} from 'node:fs'; console.log(JSON.stringify({protocol:1,fingerprint:createHash('sha256').update(readFileSync('engine/payload.txt')).digest('hex')}));\n`);
  await write("agent/cli.ts", "console.log(JSON.stringify(Bun.argv.slice(2)));\n");
  await write("node_modules/dependency/index.js", "export default 'dependency';\n");
  await write("assets/icon.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  await write("browser/host.py", "# fixture browser helper\n");
  const native = async (before = "", result = identity) => write("target/release/cutboard-native", `#!${process.execPath}\nif(JSON.stringify(Bun.argv.slice(2))!==JSON.stringify(['--engine-identity','--help']))process.exit(2);\n${before}\nconsole.log(${JSON.stringify(JSON.stringify(result))});\n`, true);
  await native();
  return { directory, sourceRoot, releasesRoot, nativePath, identity, write, native, cleanup };
}
