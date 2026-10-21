import { expect, test } from "bun:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DOMParser } from "linkedom";
import { BringForwardIcon, BringToFrontIcon, DotsIcon, FillHachureIcon, SendBackwardIcon, SendToBackIcon, UnlockedIcon } from "@excalidraw/excalidraw/components/icons";
import { iconSvg, toolAssetContents } from "../scripts/generate-assets";

async function pixels(svg: string, rotate = false) {
  const size = 96, canvas = createCanvas(size, size), context = canvas.getContext("2d");
  const image = await loadImage(Buffer.from(svg.replace("<svg", `<svg width="${size}" height="${size}"`)));
  if (rotate) { context.translate(size, size); context.rotate(Math.PI); }
  context.drawImage(image, 0, 0, size, size);
  return context.getImageData(0, 0, size, size).data;
}

test("source layer-down exports rasterize opposite their layer-up icons with the actual 180-degree rotation", async () => {
  const outputs = toolAssetContents();
  for (const [name, up, down] of [["sendBackward", BringForwardIcon, SendBackwardIcon], ["sendToBack", BringToFrontIcon, SendToBackIcon]] as const) {
    const svg = outputs.get(`assets/icons/action-${name}.svg`)!;
    expect(svg).toBe(iconSvg(down)); expect(svg).not.toContain("transform:rotate");
    const [actual, upright, rotated] = await Promise.all([pixels(svg), pixels(iconSvg(up)), pixels(iconSvg(up), true)]);
    let alpha = 0, weightedY = 0, rotatedDifference = 0, uprightDifference = 0;
    for (let index = 3; index < actual.length; index += 4) {
      const value = actual[index]!;
      alpha += value; weightedY += Math.floor(index / 4 / 96) * value;
      rotatedDifference += Math.abs(value - rotated[index]!); uprightDifference += Math.abs(value - upright[index]!);
    }
    // Rotating vectors and rotating bitmap pixels can differ at antialiased edges.
    expect(rotatedDifference / alpha).toBeLessThan(0.01); expect(uprightDifference / alpha).toBeGreaterThan(0.5);
    expect(alpha).toBeGreaterThan(0); expect(weightedY / alpha).toBeGreaterThan(47.5);
  }
});

test("icon exports preserve untransformed source bytes, mask styles and nonzero viewBox geometry", () => {
  for (const icon of [BringForwardIcon, BringToFrontIcon, FillHachureIcon, UnlockedIcon]) expect(iconSvg(icon)).toBe(renderToStaticMarkup(icon));
  expect(toolAssetContents().get("assets/icons/chrome-more.svg")).toBe(renderToStaticMarkup(DotsIcon));
  const path = createElement("path", { d: "M10 20h5v7z", stroke: "currentColor", "data-source": "preserve" });
  const icon = createElement("svg", { viewBox: "10 20 24 30", style: { transform: "rotate(180deg)", opacity: 0.5 } },
    createElement("mask", { id: "source-mask", style: { maskType: "alpha" } }, path), path);
  const svg = new DOMParser().parseFromString(iconSvg(icon), "image/svg+xml").documentElement as unknown as SVGElement;
  expect(svg.style.transform).toBeFalsy(); expect(svg.style.opacity).toBe("0.5");
  expect(svg.firstElementChild?.getAttribute("transform")).toBe("rotate(180 22 35)");
  expect(svg.querySelector("mask")?.getAttribute("style")).toBe("mask-type:alpha");
  expect([...svg.querySelectorAll("path")].map(node => [node.getAttribute("d"), node.getAttribute("stroke"), node.getAttribute("data-source")]))
    .toEqual([["M10 20h5v7z", "currentColor", "preserve"], ["M10 20h5v7z", "currentColor", "preserve"]]);
});

test("new CSS transforms or invalid transformed viewBoxes fail the source export boundary", () => {
  for (const transform of ["rotate(90deg)", "translateY(2px)", "rotate(180deg) scale(2)"]) {
    expect(() => iconSvg(createElement("svg", { viewBox: "0 0 24 24", style: { transform } }))).toThrow("Unsupported upstream icon CSS transform");
  }
  expect(() => iconSvg(createElement("svg", { viewBox: "0 0 24 24", style: { transform: "rotate(180deg)", transformOrigin: "0 0" } }))).toThrow("Unsupported upstream icon CSS transform");
  expect(() => iconSvg(createElement("svg", { viewBox: "0 0 24 24" }, createElement("g", { style: { transform: "rotate(180deg)" } })))).toThrow("Unsupported upstream icon CSS transform");
  for (const viewBox of [undefined, "0 0 24", "0 0 NaN 24", "0 0 -24 24"]) {
    expect(() => iconSvg(createElement("svg", { viewBox, style: { transform: "rotate(180deg)" } }))).toThrow("finite SVG viewBox");
  }
});
