import { alignElements } from "@excalidraw/element/align";
import { distributeElements } from "@excalidraw/element/distribute";
import { selectGroupsFromGivenElements } from "@excalidraw/element/groups";

import { rng, writeFixture } from "./fixture";
import { withBrowserText } from "./text-metrics";
import { choose, selecting, textScene, transformed } from "./transform-scene";

process.env.MODE = "test";

const cases = await withBrowserText(() => {
  const r = rng(90210);
  return Array.from({ length: 200 }, (_, n) => {
    const all = textScene(r, { frames: [0, 0], count: [3, 10] });
    const { ids } = choose(r, all, 0.7);
    const editingGroupId = r.pick([null, null, null, "g1", "g3"]);
    const chosen = all.filter((e) => ids.includes(e.id));
    const selectedGroupIds = selectGroupsFromGivenElements(chosen as any, { editingGroupId, selectedElementIds: selecting(ids), selectedGroupIds: {} });
    const axis = r.pick(["x", "y"] as const);
    const position = n % 2 ? r.pick(["start", "center", "end"] as const) : null;
    const state = { selectedElementIds: selecting(ids), selectedGroupIds, editingGroupId };
    return {
      ids, editingGroupId, groups: Object.keys(selectedGroupIds).filter((id) => selectedGroupIds[id]), axis, position,
      ...transformed(all, (scene) => {
        const selected = scene.getSelectedElements(state);
        if (position) alignElements(selected, { position, axis }, scene, state);
        else {
          // Upstream throws, before it changes anything, where a label that sticks out is at an end of the selection.
          try {
            distributeElements(selected, scene.getNonDeletedElementsMap(), { space: "between", axis }, state, scene);
          } catch (error) {
            if (!(error instanceof TypeError)) throw error;
          }
        }
      }),
    };
  });
});
writeFixture("shape", "transform-arrange", cases);
