import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";

test("selection outlines use source absolute bounds and centers for negative linear and freehand points", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "up", type: "line", x: 500, y: 400, points: [[0, 0], [0, -80]], roughness: 0 },
    { id: "left", type: "line", x: 500, y: 400, points: [[0, 0], [-120, -80]], angle: Math.PI / 4, roughness: 0 },
    { id: "free", type: "freedraw", x: 500, y: 400, points: [[0, 0], [-80, -40], [20, 30]], pressures: [0.5, 0.5, 0.5], simulatePressure: false },
  ] });
  expect(await store.snapshot()).toMatchObject({ ui: { selectionOutlines: [
    { id: "up", coords: [500, 320, 500, 400, 500, 360], angle: 0, padding: 4 },
    { id: "left", coords: [380, 320, 500, 400, 440, 360], angle: Math.PI / 4, padding: 4 },
    { id: "free", coords: [420, 360, 520, 430, 470, 395], angle: 0, padding: 4 },
  ] } });
  await store.execute("set_interface", { viewMode: true });
  expect(await store.snapshot()).toMatchObject({ ui: { selectionOutlines: [] } });
});
