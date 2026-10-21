import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FONT_FAMILY } from "@excalidraw/common";
import { TOOLS, type ToolConfig } from "@excalidraw/excalidraw/components/Tools";
import { FontFamilyCodeIcon, FontFamilyHeadingIcon, FontFamilyNormalIcon, frameToolIcon } from "@excalidraw/excalidraw/components/icons";
import { tools } from "../engine/protocol";

const root = fileURLToPath(new URL("../", import.meta.url));

/** Validate the complete tool inventory before producing any generated output. */
export function toolAssetContents(sourceTools: Readonly<Record<string, ToolConfig>> = TOOLS, commandTools: readonly string[] = tools) {
  // Magic frame has a source ToolType, but no TOOLS entry at the current pin.
  const entries = Object.entries(sourceTools);
  if (!("magicframe" in sourceTools)) entries.push(["magicframe", { icon: frameToolIcon }]);
  const source = entries.map(([name]) => name).sort(), native = [...commandTools].sort();
  if (JSON.stringify(source) !== JSON.stringify(native)) {
    throw new Error(`Upstream/native tool inventory differs. Source only: ${source.filter(name => !native.includes(name)).join(", ") || "none"}; native only: ${native.filter(name => !source.includes(name)).join(", ") || "none"}. Review protocol tools and the parity ledger before generating assets.`);
  }
  const labels: Record<string, string> = {
    freedraw: "Draw", stickynote: "Sticky note", autoshape: "Auto shape", bucketfill: "Bucket fill",
  };
  const outputs = new Map<string, string>(), rows: string[] = [];
  for (const [type, config] of entries) {
    if (!isValidElement(config.icon)) throw new Error(`Upstream tool ${type} has no renderable icon`);
    outputs.set(`assets/icons/${type}.svg`, renderToStaticMarkup(config.icon));
    const label = labels[type] ?? `${type[0]!.toUpperCase()}${type.slice(1)}`;
    const letter = config.letterKey;
    const key = typeof letter === "string" ? letter : letter?.[0];
    const shortcut = key ? `${config.shiftKey ? "Shift+" : ""}${key.toUpperCase()}` : config.numericKey ?? "";
    rows.push(`    (${JSON.stringify(type)}, ${JSON.stringify(label)}, ${JSON.stringify(shortcut)}),`);
  }
  for (const [name, icon] of [["font-normal", FontFamilyNormalIcon], ["font-code", FontFamilyCodeIcon], ["font-heading", FontFamilyHeadingIcon]] as const) {
    outputs.set(`assets/icons/${name}.svg`, renderToStaticMarkup(icon));
  }
  outputs.set("src/tools_generated.rs", `// Generated from the pinned upstream Tools.tsx by scripts/generate-assets.ts.\npub const TOOLS: &[(&str, &str, &str)] = &[\n${rows.join("\n")}\n];\n`);
  return outputs;
}

export async function writeToolAssets(projectRoot: string, outputs: ReadonlyMap<string, string>, check: boolean) {
  if (check) {
    for (const [path, content] of outputs) {
      const current = await readFile(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (!current?.equals(Buffer.from(content))) throw new Error(`Generated asset is stale: ${path}. Run bun scripts/generate-assets.ts and review the change.`);
    }
    return;
  }
  for (const [path, content] of outputs) {
    await mkdir(dirname(join(projectRoot, path)), { recursive: true });
    await writeFile(join(projectRoot, path), content);
  }
}

async function main() {
  const args = Bun.argv.slice(2), check = args.length === 1 && args[0] === "--check";
  const manifest = args.length === 2 && args[0] === "--manifest" ? args[1] : undefined;
  if (args.length && !check && !manifest) throw new Error("Usage: bun scripts/generate-assets.ts [--check | --manifest PATH]");
  const outputs = toolAssetContents();
  if (manifest) {
    // Written before generators run, so even a partial failure has a bounded cleanup inventory.
    await writeFile(manifest, JSON.stringify([
      ...outputs.keys(), "engine/cursor-hint-lifecycle.generated.ts", "assets/browser-page.html",
      ...Object.values(FONT_FAMILY).map(id => `assets/fonts/font-${id}.ttf`),
      "assets/fonts/catalog.json", "assets/fonts/metrics.json", "assets/fonts/LICENSES.txt",
    ]));
  }
  for (const script of ["cursor-hint-lifecycle.ts", "browser-page.ts"]) {
    const child = Bun.spawn([process.execPath, join(root, "scripts", script), ...(check ? ["--check"] : [])], { cwd: root, stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0) throw new Error(`${script} generation failed.`);
  }
  await writeToolAssets(root, outputs, check);
  const fonts = Bun.spawn([process.execPath, join(root, "scripts/native-fonts.ts"), ...(check ? ["--check"] : [])], { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (await fonts.exited !== 0) throw new Error("Native font generation failed.");
}

if (import.meta.main) await main();
