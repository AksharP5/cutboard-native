/** How large the editor is. Imported before upstream's helpers, which keep the first size they see. */
export const WIDTH = 1400;
export const HEIGHT = 900;

const nowhere = HTMLDivElement.prototype.getBoundingClientRect;
/** The editor fills the window; its panels have no size, as jsdom has no layout. */
export function boxOf(this: HTMLDivElement): DOMRect {
  if (!this.classList.contains("excalidraw")) return nowhere.call(this);
  return { x: 0, y: 0, left: 0, top: 0, right: WIDTH, bottom: HEIGHT, width: WIDTH, height: HEIGHT, toJSON() {} };
}
HTMLDivElement.prototype.getBoundingClientRect = boxOf;

// What the menus and popovers ask for.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
