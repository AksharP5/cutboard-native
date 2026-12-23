import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { actionFlipHorizontal, actionFlipVertical } from "@excalidraw/excalidraw/actions/actionFlip";

import { rng, writeFixture } from "./fixture";
import { withBrowserText } from "./text-metrics";
import { choose, selecting, textScene, transformed } from "./transform-scene";

process.env.MODE = "test";

const cases = await withBrowserText(() => {
  const r = rng(77077);
  return Array.from({ length: 240 }, (_, n) => {
    const all = textScene(r, { count: [1, 8], ...(n % 4 ? {} : { types: ["arrow", "arrow", "rectangle"] }) });
    let { ids } = choose(r, all, 0.5);
    // Bound arrows on their own.
    const bound = all.filter((e) => e.startBinding || e.endBinding).map((e) => e.id as string);
    if (n % 4 === 0 && bound.length) ids = bound;
    const axis = r.pick(["x", "y"] as const);
    const state = { ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 0, offsetTop: 0, selectedElementIds: selecting(ids) } as any;
    return {
      ids, axis,
      ...transformed(all, (scene) => {
        const action = axis === "x" ? actionFlipHorizontal : actionFlipVertical;
        const result = action.perform(scene.getElementsIncludingDeleted(), state, undefined as never, { scene, state, renderEnvironment: undefined } as any);
        return (result as any).elements;
      }),
    };
  });
});
writeFixture("shape", "transform-flip", cases);
