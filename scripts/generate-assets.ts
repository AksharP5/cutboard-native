import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TOOLS } from "@excalidraw/excalidraw/components/Tools";
import { FontFamilyCodeIcon, FontFamilyHeadingIcon, FontFamilyNormalIcon, frameToolIcon } from "@excalidraw/excalidraw/components/icons";

const root = fileURLToPath(new URL("../", import.meta.url));
const cursorHints = Bun.spawn([process.execPath, join(root, "scripts/cursor-hint-lifecycle.ts")], { cwd: root, stdout: "inherit", stderr: "inherit" });
if (await cursorHints.exited !== 0) throw new Error("Cursor-hint lifecycle generation failed.");
const browserPage = Bun.spawn([process.execPath, join(root, "scripts/browser-page.ts")], { cwd: root, stdout: "inherit", stderr: "inherit" });
if (await browserPage.exited !== 0) throw new Error("Browser page generation failed.");
await mkdir(join(root, "assets/icons"), { recursive: true });
const labels: Record<string, string> = {
  freedraw: "Draw", stickynote: "Sticky note", autoshape: "Auto shape", bucketfill: "Bucket fill",
};
const entries = [...Object.entries(TOOLS), ["magicframe", { icon: frameToolIcon }] as const];
const rows: string[] = [];
for (const [type, config] of entries) {
  if (!isValidElement(config.icon)) throw new Error(`Upstream tool ${type} has no renderable icon`);
  await writeFile(join(root, `assets/icons/${type}.svg`), renderToStaticMarkup(config.icon));
  const label = labels[type] ?? `${type[0]!.toUpperCase()}${type.slice(1)}`;
  const letter = "letterKey" in config ? config.letterKey : undefined;
  const key = typeof letter === "string" ? letter : letter?.[0];
  const shortcut = key ? `${"shiftKey" in config && config.shiftKey ? "Shift+" : ""}${key.toUpperCase()}`
    : "numericKey" in config ? config.numericKey ?? "" : "";
  rows.push(`    (${JSON.stringify(type)}, ${JSON.stringify(label)}, ${JSON.stringify(shortcut)}),`);
}
for (const [name, icon] of [["font-normal", FontFamilyNormalIcon], ["font-code", FontFamilyCodeIcon], ["font-heading", FontFamilyHeadingIcon]] as const) {
  await writeFile(join(root, `assets/icons/${name}.svg`), renderToStaticMarkup(icon));
}
await writeFile(join(root, "src/tools_generated.rs"), `// Generated from the pinned upstream Tools.tsx by scripts/generate-assets.ts.\npub const TOOLS: &[(&str, &str, &str)] = &[\n${rows.join("\n")}\n];\n`);

const fonts = Bun.spawn([process.execPath, join(root, "scripts/native-fonts.ts")], { cwd: root, stdout: "inherit", stderr: "inherit" });
if (await fonts.exited !== 0) throw new Error("Native font generation failed.");
