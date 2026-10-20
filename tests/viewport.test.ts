import { expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { AppViewport } from "@excalidraw/excalidraw/components/App.viewport";
import { parseParams } from "../engine/protocol";
import { nativeViewport, sideUiSchema, type SideUi } from "../engine/viewport";

test("native side UI validation accepts measured geometry and rejects invalid or ambiguous snapshots", () => {
  const rect: SideUi[number] = { name: "stylesPanel", side: "left", left: 16, top: 100, right: 236, bottom: 500, visible: true };
  expect(parseParams("set_viewport", { width: 1000, height: 700, sideUi: [rect] }).sideUi).toEqual([rect]);
  expect(parseParams("set_viewport", { width: 1000 }).sideUi).toBeUndefined();
  for (const changed of [{ right: 10 }, { bottom: 90 }, { left: Infinity }, { top: NaN }, { name: "unknown" }]) expect(() => sideUiSchema.parse([{ ...rect, ...changed }])).toThrow();
  expect(() => sideUiSchema.parse([rect, rect])).toThrow("only once");
  expect(sideUiSchema.parse([{ ...rect, left: -50, top: -10 }])).toHaveLength(1);
  expect(nativeViewport(1000).getSideInsets(["stylesPanel", "sidebar", "stats"], { reserve: { stylesPanel: true, sidebar: true } })).toEqual({ left: 0, right: 0 });
  expect(nativeViewport(1000).getSideUIRect("stats")).toBeNull();
});

test("native rectangle callbacks match upstream measurement, hidden reservation and physical sides", () => {
  const { document } = parseHTML("<html><body><div id='canvas'></div></body></html>");
  const container = document.getElementById("canvas")!;
  let width = 1000;
  const origin = { left: 37, top: 19 };
  container.getBoundingClientRect = () => ({ ...origin, right: origin.left + width, bottom: 719, width, height: 700 } as DOMRect);
  const source = new AppViewport({ state: { get width() { return width; } }, editorInterface: { formFactor: "desktop" } } as unknown as ConstructorParameters<typeof AppViewport>[0], {
    getContainer: () => container as unknown as HTMLDivElement, getStylesPanelMode: () => "full", isGestureActive: () => false,
  });
  const render = (rectangles: SideUi) => {
    container.replaceChildren();
    for (const rect of rectangles.filter(rect => rect.visible)) {
      const node = document.createElement("div");
      node.setAttribute("data-viewport-ui", "side"); node.setAttribute("data-viewport-ui-name", rect.name);
      node.getBoundingClientRect = () => ({ left: origin.left + rect.left, top: origin.top + rect.top, right: origin.left + rect.right, bottom: origin.top + rect.bottom, width: rect.right - rect.left, height: rect.bottom - rect.top } as DOMRect);
      container.appendChild(node);
    }
  };
  let rects: SideUi = [
    { name: "stylesPanel", side: "left", left: 16, top: 100, right: 236, bottom: 500, visible: true },
    { name: "sidebar", side: "right", left: 700, top: 80, right: 984, bottom: 600, visible: true },
    { name: "stats", side: "right", left: 800, top: 40, right: 984, bottom: 250, visible: true },
  ];
  render(rects);
  const names = ["stylesPanel", "sidebar", "stats"] as const;
  const native = nativeViewport(width, rects);
  expect(native.getSideInsets(names)).toEqual(source.getSideInsets(names));
  expect(native.getSideInsets(names)).toEqual({ left: 236, right: 300 });
  for (const name of names) expect(native.getSideUIRect(name)).toEqual(source.getSideUIRect(name));
  rects = rects.map(rect => ({ ...rect, visible: false })); render(rects);
  const hidden = nativeViewport(width, rects);
  expect(hidden.getSideInsets(names)).toEqual(source.getSideInsets(names)); expect(hidden.getSideUIRect("stats")).toBeNull();
  const reserved = { reserve: { stylesPanel: true, sidebar: true } };
  expect(hidden.getSideInsets(names, reserved)).toEqual(source.getSideInsets(names, reserved));
  expect(hidden.getSideInsets(names, reserved)).toEqual({ left: 236, right: 300 });
  width = 800;
  rects = rects.map(rect => rect.side === "right" ? { ...rect, left: rect.left - 200, right: rect.right - 200 } : rect);
  expect(nativeViewport(width, rects).getSideInsets(names, reserved)).toEqual(source.getSideInsets(names, reserved));
  rects = [{ name: "stylesPanel", side: "right", left: 564, right: 784, top: 100, bottom: 500, visible: true }]; render(rects);
  expect(nativeViewport(width, rects).getSideInsets(["stylesPanel"])).toEqual(source.getSideInsets(["stylesPanel"]));
});
