/** How large the editor is. Imported before upstream's helpers, which keep the first size they see. */
export const WIDTH = 1400;
export const HEIGHT = 900;

window.HTMLDivElement.prototype.getBoundingClientRect = () => ({
  x: 0, y: 0, left: 0, top: 0, right: WIDTH, bottom: HEIGHT, width: WIDTH, height: HEIGHT, toJSON() {},
});

// What the menus and popovers ask for.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
