import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
const launcher = join(homedir(), ".local/bin/cutboard-native");
const desktop = join(data, "applications/dev.akshar.CutboardNative.desktop");
const icon = join(data, "icons/hicolor/scalable/apps/cutboard-native.svg");
const mime = join(data, "mime/packages/cutboard-native.xml");
const marker = "Cutboard Native managed launcher";
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const existing = await readFile(launcher, "utf8").catch(error => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (existing && !existing.includes(marker)) throw new Error(`Refusing to overwrite an unrelated launcher: ${launcher}`);
if (!await Bun.file(join(root, "target/release/cutboard-native")).exists()) {
  throw new Error("Build the native app first: cargo build --release");
}
for (const path of [launcher, desktop, icon, mime]) await mkdir(dirname(path), { recursive: true });
await writeFile(launcher, `#!/bin/sh
# ${marker}
set -eu
if [ "$#" -eq 1 ] && [ -f "$1" ]; then
  exec ${quote(process.execPath)} ${quote(join(root, "agent/cli.ts"))} --file "$1" gui
fi
exec ${quote(process.execPath)} ${quote(join(root, "agent/cli.ts"))} "$@"
`);
await chmod(launcher, 0o755);
await writeFile(desktop, `[Desktop Entry]
Type=Application
Name=Cutboard Native
Comment=Native Excalidraw canvas with agent control
Exec="${launcher.replaceAll('"', '\\"')}" %u
Icon=cutboard-native
Terminal=false
StartupWMClass=dev.akshar.CutboardNative
Categories=Graphics;2DGraphics;
Keywords=Excalidraw;Drawing;Whiteboard;
MimeType=application/vnd.excalidraw+json;x-scheme-handler/cutboard-native;
`);
await writeFile(icon, `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="28" fill="#6965db"/><path d="M27 33l46-3 2 39-48 3zM80 53l23 1-1 42-37-1 1-20M48 52l39 26m-15-1 16 2-4-15" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
await writeFile(mime, `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/vnd.excalidraw+json">
    <comment>Excalidraw drawing</comment><glob pattern="*.excalidraw"/>
  </mime-type>
</mime-info>
`);
for (const command of [["update-desktop-database", dirname(desktop)], ["update-mime-database", join(data, "mime")]]) {
  if (!Bun.which(command[0]!)) continue;
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  if (await child.exited !== 0) throw new Error(`${command[0]} failed: ${await new Response(child.stderr).text()}`);
}
console.log(`Installed ${desktop}. Cutboard Native is available in Omarchy's application menu.`);
