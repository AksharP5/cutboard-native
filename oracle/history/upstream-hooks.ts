/**
 * Lets the oracle see the two layout calls that undo makes. `delta.ts` is loaded with these call sites going through
 * `globalThis.historyLayout`; nothing else about it changes. Import this first, and whatever imports upstream with `import()`.
 */
import { plugin } from "bun";
import { readFileSync } from "node:fs";

plugin({
  name: "history-layout",
  setup(build) {
    build.onLoad({ filter: /packages\/history\/src\/delta\.ts$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const contents = source
        .replace("      redrawTextBoundingBox(boundText,", "      (globalThis as any).historyLayout.text(redrawTextBoundingBox, boundText,")
        .replace("        updateBoundElements(\n", "        (globalThis as any).historyLayout.arrows(updateBoundElements,\n");
      if (contents.split("historyLayout").length !== 3) throw new Error("upstream's layout calls moved");
      return { contents, loader: "ts" };
    });
  },
});
