import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DOMParser } from "linkedom";
import { FONT_FAMILY, STROKE_WIDTH_KEYS, getStrokeWidthByKey } from "@excalidraw/common";
import { TOOLS, type ToolConfig } from "@excalidraw/excalidraw/components/Tools";
import { FontFamilyCodeIcon, FontFamilyHeadingIcon, FontFamilyNormalIcon, frameToolIcon } from "@excalidraw/excalidraw/components/icons";
import * as icons from "@excalidraw/excalidraw/components/icons";
import { tools } from "../engine/protocol";

const root = fileURLToPath(new URL("../", import.meta.url));

export function iconSvg(icon: Parameters<typeof renderToStaticMarkup>[0]) {
  const markup = renderToStaticMarkup(icon);
  if (!/\btransform(?:-[\w-]+)?\s*:/i.test(markup)) return markup;
  const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement as unknown as SVGElement;
  if (svg.localName !== "svg" || svg.style.transform !== "rotate(180deg)") throw new Error("Unsupported upstream icon CSS transform. Review the native SVG export before generating assets.");
  for (const element of [svg, ...svg.querySelectorAll("[style]")]) {
    const transforms = [...(element.getAttribute("style") ?? "").matchAll(/(?:^|;)\s*(transform(?:-[\w-]+)?)\s*:/gi)];
    if (!transforms.length) continue;
    if (element !== svg || transforms.length !== 1 || transforms[0]![1] !== "transform") throw new Error("Unsupported upstream icon CSS transform. Review the native SVG export before generating assets.");
  }
  const viewBox = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const [x = NaN, y = NaN, width = NaN, height = NaN] = viewBox;
  if (viewBox.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || width <= 0 || height <= 0) throw new Error("A transformed upstream icon needs a finite SVG viewBox with positive dimensions.");
  svg.style.removeProperty("transform");
  if (!svg.getAttribute("style")?.trim()) svg.removeAttribute("style");
  // Native SVG paint ignores root CSS transforms; source's two downward icons use this rotation.
  const group = svg.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "g");
  group.setAttribute("transform", `rotate(180 ${x + width / 2} ${y + height / 2})`);
  group.append(...svg.childNodes);
  svg.append(group);
  return svg.outerHTML;
}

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
  const outputs = new Map<string, string>(), rows: string[] = [], shortcutRows: string[] = [];
  for (const [type, config] of entries) {
    if (!isValidElement(config.icon)) throw new Error(`Upstream tool ${type} has no renderable icon`);
    outputs.set(`assets/icons/${type}.svg`, iconSvg(config.icon));
    const label = labels[type] ?? `${type[0]!.toUpperCase()}${type.slice(1)}`;
    const letter = config.letterKey;
    const key = typeof letter === "string" ? letter : letter?.[0];
    const shortcut = key ? `${config.shiftKey ? "Shift+" : ""}${key.toUpperCase()}` : config.numericKey ?? "";
    rows.push(`    (${JSON.stringify(type)}, ${JSON.stringify(label)}, ${JSON.stringify(shortcut)}),`);
    const letterShortcut = key ? `${config.shiftKey ? "Shift+" : ""}${key.toUpperCase()}` : "";
    shortcutRows.push(`    (${JSON.stringify(type)}, ${JSON.stringify(letterShortcut)}, ${JSON.stringify(config.numericKey ?? "")}),`);
  }
  for (const [name, icon] of [["font-normal", FontFamilyNormalIcon], ["font-code", FontFamilyCodeIcon], ["font-heading", FontFamilyHeadingIcon]] as const) {
    outputs.set(`assets/icons/${name}.svg`, iconSvg(icon));
  }
  const toggleTools = entries.filter(([, config]) => config.toggle).map(([type]) => JSON.stringify(type));
  outputs.set("src/tools_generated.rs", `// Generated from the pinned upstream Tools.tsx by scripts/generate-assets.ts.\npub const TOOLS: &[(&str, &str, &str)] = &[\n${rows.join("\n")}\n];\npub const TOOL_SHORTCUTS: &[(&str, &str, &str)] = &[\n${shortcutRows.join("\n")}\n];\npub const TOGGLE_TOOLS: &[&str] = &[${toggleTools.join(", ")}];\n`);
  const propertyIcons = [
    ["fillStyle", "hachure", icons.FillHachureIcon], ["fillStyle", "cross-hatch", icons.FillCrossHatchIcon],
    ["fillStyle", "solid", icons.FillSolidIcon], ["fillStyle", "zigzag", icons.FillZigZagIcon],
    ["strokeWidthKey", "thin", icons.StrokeWidthBaseIcon], ["strokeWidthKey", "medium", icons.StrokeWidthBoldIcon], ["strokeWidthKey", "bold", icons.StrokeWidthExtraBoldIcon],
    ["strokeStyle", "solid", icons.StrokeWidthBaseIcon], ["strokeStyle", "dashed", icons.StrokeStyleDashedIcon], ["strokeStyle", "dotted", icons.StrokeStyleDottedIcon],
    ["roughness", "0", icons.SloppinessArchitectIcon], ["roughness", "1", icons.SloppinessArtistIcon], ["roughness", "2", icons.SloppinessCartoonistIcon],
    ["roundness", "sharp", icons.EdgeSharpIcon], ["roundness", "round", icons.EdgeRoundIcon],
    ["arrowType", "sharp", icons.sharpArrowIcon], ["arrowType", "round", icons.roundArrowIcon], ["arrowType", "elbow", icons.elbowArrowIcon],
    ["freedrawMode", "constant", icons.strokeVariabilityConstantIcon], ["freedrawMode", "variable", icons.strokeVariabilityVariableIcon],
    ["textAlign", "left", icons.TextAlignLeftIcon], ["textAlign", "center", icons.TextAlignCenterIcon], ["textAlign", "right", icons.TextAlignRightIcon],
  ] as const;
  const themedIcons = [
    ["verticalAlign", "top", icons.TextAlignTopIcon], ["verticalAlign", "middle", icons.TextAlignMiddleIcon], ["verticalAlign", "bottom", icons.TextAlignBottomIcon],
  ] as const;
  const propertyRows: string[] = [];
  for (const [key, value, icon] of propertyIcons) {
    const path = `icons/property-${key}-${value}`;
    outputs.set(`assets/${path}.svg`, iconSvg(icon));
    propertyRows.push(`    (${JSON.stringify(key)}, ${JSON.stringify(value)}, ${JSON.stringify(path)}, false),`);
  }
  for (const [key, value, Icon] of themedIcons) {
    const path = `icons/property-${key}-${value}`;
    for (const theme of ["light", "dark"] as const) outputs.set(`assets/${path}-${theme}.svg`, iconSvg(createElement(Icon, { theme })));
    propertyRows.push(`    (${JSON.stringify(key)}, ${JSON.stringify(value)}, ${JSON.stringify(path)}, true),`);
  }
  const arrowheads = [
    ["null", icons.ArrowheadNoneIcon], ["arrow", icons.ArrowheadArrowIcon], ["bar", icons.ArrowheadBarIcon],
    ["triangle", icons.ArrowheadTriangleIcon], ["triangle_outline", icons.ArrowheadTriangleOutlineIcon],
    ["circle", icons.ArrowheadCircleIcon], ["circle_outline", icons.ArrowheadCircleOutlineIcon],
    ["diamond", icons.ArrowheadDiamondIcon], ["diamond_outline", icons.ArrowheadDiamondOutlineIcon],
    ["cardinality_one", icons.ArrowheadCardinalityOneIcon], ["cardinality_many", icons.ArrowheadCardinalityManyIcon],
    ["cardinality_one_or_many", icons.ArrowheadCardinalityOneOrManyIcon], ["cardinality_exactly_one", icons.ArrowheadCardinalityExactlyOneIcon],
    ["cardinality_zero_or_one", icons.ArrowheadCardinalityZeroOrOneIcon], ["cardinality_zero_or_many", icons.ArrowheadCardinalityZeroOrManyIcon],
  ] as const;
  for (const key of ["startArrowhead", "endArrowhead"]) for (const [value, Icon] of arrowheads) {
    const path = `icons/property-${key}-${value}`;
    outputs.set(`assets/${path}.svg`, iconSvg(createElement(Icon, { flip: key === "startArrowhead" })));
    propertyRows.push(`    (${JSON.stringify(key)}, ${JSON.stringify(value)}, ${JSON.stringify(path)}, false),`);
  }
  const actionIcons = [
    ["sendToBack", icons.SendToBackIcon], ["sendBackward", icons.SendBackwardIcon], ["bringForward", icons.BringForwardIcon], ["bringToFront", icons.BringToFrontIcon],
    ["duplicateSelection", icons.DuplicateIcon], ["deleteSelectedElements", icons.TrashIcon], ["hyperlink", icons.LinkIcon],
    ["alignLeft", icons.AlignLeftIcon], ["alignHorizontallyCentered", icons.CenterHorizontallyIcon], ["alignRight", icons.AlignRightIcon],
    ["alignTop", icons.AlignTopIcon], ["alignVerticallyCentered", icons.CenterVerticallyIcon], ["alignBottom", icons.AlignBottomIcon],
    ["distributeHorizontally", icons.DistributeHorizontallyIcon], ["distributeVertically", icons.DistributeVerticallyIcon],
  ] as const;
  const actionRows: string[] = [];
  for (const [name, icon] of actionIcons) {
    const path = `icons/action-${name}.svg`;
    outputs.set(`assets/${path}`, iconSvg(icon));
    actionRows.push(`    (${JSON.stringify(name)}, ${JSON.stringify(path)}),`);
  }
  for (const [name, Icon] of [["group", icons.GroupIcon], ["ungroup", icons.UngroupIcon]] as const) {
    for (const theme of ["light", "dark"] as const) {
      outputs.set(`assets/icons/action-${name}-${theme}.svg`, iconSvg(createElement(Icon, { theme })));
    }
    actionRows.push(`    (${JSON.stringify(name)}, ${JSON.stringify(`icons/action-${name}`)}),`);
  }
  outputs.set("assets/icons/tool-locked.svg", iconSvg(icons.LockedIcon));
  outputs.set("assets/icons/tool-unlocked.svg", iconSvg(icons.UnlockedIcon));
  for (const [name, icon] of [
    ["menu", icons.HamburgerMenuIcon], ["library", icons.LibraryIcon], ["more", icons.DotsIcon],
    ["zoom-in", icons.ZoomInIcon], ["zoom-out", icons.ZoomOutIcon],
    ["undo", icons.UndoIcon], ["redo", icons.RedoIcon], ["help", icons.HelpIconThin],
  ] as const) outputs.set(`assets/icons/chrome-${name}.svg`, iconSvg(icon));
  const widths = STROKE_WIDTH_KEYS.map(key => `    (${JSON.stringify(key)}, ${getStrokeWidthByKey("rectangle", key)}f64, ${getStrokeWidthByKey("freedraw", key)}f64),`);
  outputs.set("src/properties_generated.rs", `// Generated from pinned upstream property icons and stroke widths by scripts/generate-assets.ts.\n#[rustfmt::skip]\npub const PROPERTY_ICONS: &[(&str, &str, &str, bool)] = &[\n${propertyRows.join("\n")}\n];\n#[rustfmt::skip]\npub const ACTION_ICONS: &[(&str, &str)] = &[\n${actionRows.join("\n")}\n];\n#[rustfmt::skip]\npub const STROKE_WIDTHS: &[(&str, f64, f64)] = &[\n${widths.join("\n")}\n];\n`);
  return outputs;
}

export async function writeToolAssets(projectRoot: string, outputs: ReadonlyMap<string, string>, check: boolean) {
  for (const [path, content] of outputs) {
    const current = await readFile(join(projectRoot, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    // Unchanged outputs keep their timestamps, so Cargo does not rebuild the native app.
    if (current?.equals(Buffer.from(content))) continue;
    if (check) throw new Error(`Generated asset is stale: ${path}. Run bun run assets:generate and review the change.`);
    await mkdir(dirname(join(projectRoot, path)), { recursive: true });
    await writeFile(join(projectRoot, path), content);
  }
}

async function main() {
  const args = Bun.argv.slice(2), check = args.length === 1 && args[0] === "--check";
  const manifest = args.length === 2 && args[0] === "--manifest" ? args[1] : undefined;
  if (args.length && !check && !manifest) throw new Error("Usage: bun run assets:generate [--check | --manifest PATH]");
  const outputs = toolAssetContents();
  if (manifest) {
    // Written before generators run, so even a partial failure has a bounded cleanup inventory.
    await writeFile(manifest, JSON.stringify([
      ...outputs.keys(), "engine/cursor-hint-lifecycle.generated.ts", "engine/dimension-lifecycle.generated.ts", "engine/freehand-lifecycle.generated.ts", "engine/touch-lifecycle.generated.ts", "assets/browser-page.html",
      ...Object.values(FONT_FAMILY).map(id => `assets/fonts/font-${id}.ttf`),
      "assets/fonts/catalog.json", "assets/fonts/metrics.json", "assets/fonts/LICENSES.txt",
    ]));
  }
  for (const script of ["cursor-hint-lifecycle.ts", "dimension-lifecycle.ts", "freehand-lifecycle.ts", "touch-lifecycle.ts", "browser-page.ts"]) {
    const child = Bun.spawn([process.execPath, join(root, "scripts", script), ...(check ? ["--check"] : [])], { cwd: root, stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0) throw new Error(`${script} generation failed.`);
  }
  await writeToolAssets(root, outputs, check);
  const fonts = Bun.spawn([process.execPath, "--tsconfig-override", join(root, "tsconfig.json"), join(root, "scripts/native-fonts.ts"), ...(check ? ["--check"] : [])], { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (await fonts.exited !== 0) throw new Error("Native font generation failed.");
}

if (import.meta.main) await main();
