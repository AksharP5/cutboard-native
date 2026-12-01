import { lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stageRelease } from "./release";

const marker = "Cutboard Native managed launcher";
const integrationMarker = "Cutboard Native managed integration";
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const originalIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#6965db"/><path d="M27 33l46-3 2 39-48 3zM80 53l23 1-1 42-37-1 1-20M48 52l39 26m-15-1 16 2-4-15" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const originalMime = `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/vnd.excalidraw+json">
    <comment>Excalidraw drawing</comment><glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
`;

export async function installApp(options: { sourceRoot?: string; dataHome?: string; binDir?: string } = {}) {
  const sourceRoot = resolve(options.sourceRoot ?? fileURLToPath(new URL("../", import.meta.url)));
  const data = resolve(options.dataHome ?? (process.env.XDG_DATA_HOME || join(homedir(), ".local/share")));
  const launcher = join(resolve(options.binDir ?? join(homedir(), ".local/bin")), "cutboard-native");
  const desktop = join(data, "applications/dev.akshar.CutboardNative.desktop");
  const icon = join(data, "icons/hicolor/scalable/apps/cutboard-native.svg");
  const mime = join(data, "mime/packages/cutboard-native.xml");
  for (const [path, accepts] of [
    [launcher, (text: string) => text.includes(marker)],
    [desktop, (text: string) => text.includes("StartupWMClass=dev.akshar.CutboardNative")],
    [icon, (text: string) => text === originalIcon || text.includes(integrationMarker)],
    [mime, (text: string) => text === originalMime || text.includes(integrationMarker)],
  ] as const) await requireManaged(path, accepts);

  const release = await stageRelease({ sourceRoot, releasesRoot: join(data, "cutboard-native/releases") });
  const executable = quote(join(release.root, "bin/bun"));
  const config = quote(join(release.root, "tsconfig.json"));
  const cli = quote(join(release.root, "agent/cli.ts"));
  const launch = `#!/bin/sh
# ${marker}
set -eu
if [ "$#" -eq 1 ] && [ -f "$1" ]; then
  exec ${executable} --tsconfig-override ${config} ${cli} --file "$1" gui
fi
exec ${executable} --tsconfig-override ${config} ${cli} "$@"
`;
  await atomicWrite(icon, `${originalIcon}\n<!-- ${integrationMarker} -->\n`);
  await atomicWrite(mime, originalMime.replace("<mime-info", `<!-- ${integrationMarker} -->\n<mime-info`));
  await atomicWrite(desktop, `# ${integrationMarker}
[Desktop Entry]
Type=Application
Name=Cutboard Native
Comment=Native Excalidraw canvas with agent control
Exec="${launcher.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("`", "\\`").replaceAll("$", "\\$").replaceAll("%", "%%")}" %u
Icon=cutboard-native
Terminal=false
StartupWMClass=dev.akshar.CutboardNative
Categories=Graphics;2DGraphics;
Keywords=Excalidraw;Drawing;Whiteboard;
MimeType=application/vnd.excalidraw+json;x-scheme-handler/cutboard-native;
`);
  for (const command of [["update-desktop-database", dirname(desktop)], ["update-mime-database", join(data, "mime")]]) {
    if (!Bun.which(command[0]!)) continue;
    const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", timeout: 30_000, killSignal: "SIGKILL" });
    const [, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(`${command[0]} failed: ${stderr.trim()}`);
  }
  // Publish only after the sealed runtime and desktop integration are ready.
  await requireManaged(launcher, text => text.includes(marker));
  await atomicWrite(launcher, launch, 0o755);
  return { ...release, launcher, desktop };
}

async function requireManaged(path: string, accepts: (text: string) => boolean) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return;
  if (!info.isFile() || !accepts(await readFile(path, "utf8"))) throw new Error(`Refusing to overwrite an unrelated installation file: ${path}`);
}

async function atomicWrite(path: string, text: string, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx", mode });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  }
}

if (import.meta.main) {
  const installed = await installApp();
  console.log(`Installed ${installed.desktop}. Runtime ${installed.releaseId} is available in your application menu.`);
}
