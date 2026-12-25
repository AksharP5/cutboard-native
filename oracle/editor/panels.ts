/** What the panels of the interface show, for `Case.watch`. `app/editor/replay_panel_tests.blood` has the other side. */
import { getTargetElements } from "@excalidraw/element";

import { getShapeActionPredicates } from "../../components/shapeActionPredicates";

import { messages } from "./recorder";

import type { Recorder } from "./recorder";

// Popovers want one, and jsdom has none.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

type Component = { name: string; props: any; dom: Element | null };
type Fiber = { child: Fiber | null; sibling: Fiber | null; return: Fiber | null; type: any; memoizedProps: any; stateNode: any };

const firstNode = (fiber: Fiber | null): Element | null => {
  for (; fiber; fiber = fiber.sibling) {
    const node = typeof fiber.type === "string" ? fiber.stateNode as Element : firstNode(fiber.child);
    if (node) return node;
  }
  return null;
};

/** Every component on the page with this name, in order. */
export function components(...names: string[]): Component[] {
  const container = document.querySelector(".excalidraw")!;
  let fiber = (container as any)[Object.keys(container).find(key => key.startsWith("__reactFiber$"))!] as Fiber;
  while (fiber.return) fiber = fiber.return;
  const out: Component[] = [];
  const visit = (node: Fiber | null) => {
    for (; node; node = node.sibling) {
      const type = node.type?.type ?? node.type?.render ?? node.type;
      const props = node.memoizedProps;
      // It has no name of its own.
      const isFontPicker = typeof type === "function" && props && "selectedFontFamily" in props && "onPopupChange" in props;
      const name = isFontPicker ? "FontPicker" : typeof type === "function" ? type.displayName ?? type.name : null;
      if (name && names.includes(name)) out.push({ name, props, dom: firstNode(node.child) });
      visit(node.child);
    }
  };
  visit(fiber.stateNode.current);
  return out;
}

const RADIOS: { [group: string]: string } = {
  "stroke-width": "strokeWidth", sloppiness: "roughness", "strokeOptions.variability": "freedrawMode", strokeStyle: "strokeStyle",
  "font-size": "fontSize", edges: "roundness", arrowtypes: "arrowType",
};

/** The style panel: what is on it and the value every control has, "mixed" where the selection has no common one. */
export function stylePanel(r: Recorder) {
  const { h } = r;
  const elementsMap = h.app.scene.getNonDeletedElementsMap();
  const sections = getShapeActionPredicates(h.state, getTargetElements(elementsMap, h.state), elementsMap, h.app);
  const out: { [key: string]: unknown } = {
    "style.shown": Boolean(document.querySelector(".selected-shape-actions")),
    "style.sections": Object.entries(sections).filter(([, isOn]) => isOn).map(([name]) => name).sort(),
  };
  const mixed = (value: unknown) => value ?? "mixed";
  for (const { name, props } of components("RadioSelection", "TopPicks", "IconPicker", "Range", "FontPicker")) {
    if (name === "RadioSelection") {
      const control = props.group === "text-align" ? (props.options.some((option: any) => option.value === "middle") ? "verticalAlign" : "textAlign")
        : props.group ? RADIOS[props.group] : "fillStyle";
      if (control) out[`style.${control}`] = mixed(props.value);
      if (control === "fillStyle") out["style.isZigzag"] = Boolean(props.options[0].active);
    } else if (name === "TopPicks" && props.type !== "canvasBackground") {
      const control = props.type === "elementStroke" ? "stroke" : "background";
      out[`style.${control}Color`] = mixed(props.activeColor);
      out[`style.${control}Picks`] = props.topPicks;
    } else if (name === "IconPicker" && props.label.startsWith("arrowhead_")) {
      out[`style.${props.label}`] = props.value;
    } else if (name === "Range" && props.testId === "opacity") {
      out["style.opacity"] = props.hasCommonValue ? props.value : "mixed";
    } else if (name === "FontPicker") {
      out["style.fontFamily"] = mixed(props.selectedFontFamily);
    }
  }
  return out;
}

/** The items on offer of the open context menu, "-" for a separator and a list for the submenu; `null` when closed. */
export function contextMenu(r: Recorder) {
  const { app, state } = r.h;
  if (!state.contextMenu) return { menu: null };
  // A separator is known by its style only.
  const shown = [...document.querySelectorAll(".context-menu [data-testid], .context-menu div[style*='height: 1px']")]
    .filter(item => !item.closest(".context-menu-submenu"))
    .map(item => item.getAttribute("data-testid") ?? "-");
  const arrange = state.contextMenu.items.find(item => item && item !== "separator" && "items" in item) as { items: any[] } | undefined;
  return {
    menu: shown,
    arrange: shown.includes("arrange")
      ? arrange!.items.filter(item => item && item !== "separator" && (!item.predicate || item.predicate(r.h.elements, state, app.props, app))).map(item => item.name)
      : null,
  };
}

const statsFields = () => components("StatsDragInput").filter(({ props }) => props.editable !== false);
/** What the field with this node in it is about. */
export const statsPropertyOf = (node: Element): string | undefined =>
  (document.querySelector(".exc-stats") ? statsFields().find(({ dom }) => dom?.contains(node))?.props.property : undefined);
export const statsField = (property: string) => {
  const field = statsFields().find(({ props }) => props.property === property);
  if (!field) throw new Error(`no field ${property}`);
  return { label: field.dom!.querySelector(".drag-input-label")!, input: field.dom!.querySelector<HTMLInputElement>("input")! };
};

/** The stats panel: its fields with their values, and what kind of element it is about. */
export function statsPanel() {
  const type = document.querySelector("[data-testid=stats-element-type]")?.textContent;
  return {
    "stats.fields": statsFields().map(({ props }) => [props.property, props.value]),
    "stats.heading": type ? messages.get(type) ?? type : null,
  };
}

/** The size of everything drawn. It is worked out 50 ms after a change. */
export function statsScene() {
  const rows = [...document.querySelectorAll(".exc-stats__row > div:nth-child(2)")].slice(0, 3);
  return { "stats.scene": rows.map(row => Number(row.textContent)) };
}

/** The search panel: what it counts and lists, and what it marks on the canvas. */
export function searchPanel({ h, named }: Recorder) {
  const { searchMatches, openSidebar } = h.state;
  const panel = document.querySelector(".layer-ui__search");
  const count = panel?.querySelector(".layer-ui__search-count");
  return {
    "search.tab": openSidebar ? openSidebar.tab ?? "" : null,
    "search.query": panel?.querySelector("input")?.value ?? null,
    "search.count": count ? /^[\d /]*/.exec(count.textContent!)![0].trim() : null,
    "search.nothing": Boolean(count && !panel!.querySelector(".result-nav") && count.textContent),
    "search.results": [...panel?.querySelectorAll(".layer-ui__result-item") ?? []].map(item =>
      [item.classList.contains("active"), item.querySelector("b")!.textContent, item.textContent]),
    "search.marked": searchMatches && [named(searchMatches.focusedId), ...searchMatches.matches.map(match => [named(match.id), match.focus])],
    "search.lines": searchMatches && searchMatches.matches.flatMap(match =>
      match.matchedLines.flatMap(line => [line.offsetX, line.offsetY, line.width, line.height, line.showOnCanvas ? 1 : 0])),
  };
}
