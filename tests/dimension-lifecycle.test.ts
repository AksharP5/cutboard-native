import { expect, test } from "bun:test";
import { generateDimensionLifecycle } from "../scripts/dimension-lifecycle";

const sourceRoot = new URL("../upstream/excalidraw/packages/excalidraw/components/Stats/", import.meta.url);

test("numeric dimension callbacks are generated from reviewed source and reject unreviewed changes", async () => {
  const single = await Bun.file(new URL("Dimension.tsx", sourceRoot)).text();
  const multiple = await Bun.file(new URL("MultiDimension.tsx", sourceRoot)).text();
  const input = await Bun.file(new URL("DragInput.tsx", sourceRoot)).text();
  expect(generateDimensionLifecycle(single, multiple, input)).toBe(await Bun.file(new URL("../engine/dimension-lifecycle.generated.ts", import.meta.url)).text());
  for (const [changedSingle, changedMultiple, changedInput] of [[`${single}\n`, multiple, input], [single, `${multiple}\n`, input], [single, multiple, `${input}\n`]]) {
    expect(() => generateDimensionLifecycle(changedSingle!, changedMultiple!, changedInput!)).toThrow("Pinned numeric dimension source changed");
  }
});
