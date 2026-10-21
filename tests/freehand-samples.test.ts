import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { DocumentStore } from "../engine/document";
import { commandManifest } from "../engine/protocol";

const owner = { clientId: "pen" };
async function start() {
  const store = new DocumentStore();
  await store.execute("set_tool", { tool: "freedraw" }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 300, y: 300, pressure: .2 }, owner);
  return store;
}
function shape(store: DocumentStore) {
  const element = store.document.elements.find(element => element.type === "freedraw" && !element.isDeleted);
  assert(element?.type === "freedraw");
  return element;
}

test("ordered free draw chunks retain every source point and pressure, final geometry, cancellation and one stroke history", async () => {
  const individual = await start(), batched = await start();
  try {
    const moves = Array.from({ length: 1419 }, (_, index) => ({
      x: 300 + index / 4, y: 300 + Math.sin(index / 12) * 50,
      pressure: (index % 9 + 1) / 10, timeStamp: index, shift: index > 700,
    }));
    for (const move of moves) await individual.execute("ui.pointer", { ...move, phase: "move" }, owner);
    for (let index = 0; index < moves.length; index += 64) {
      await batched.execute("canvas_input", { event: { type: "pointer_moves", moves: moves.slice(index, index + 64) } }, owner);
    }
    for (const store of [individual, batched]) await store.execute("ui.pointer", { phase: "up", ...moves.at(-1)! }, owner);
    const expected = shape(individual), actual = shape(batched);
    for (const key of ["points", "pressures", "simulatePressure", "x", "y", "width", "height", "strokeWidth"] as const) {
      expect(actual[key]).toEqual(expected[key]);
    }
    expect(actual.points.length).toBe(moves.length + 2);
    await batched.execute("undo");
    expect(batched.document.elements.every(element => element.isDeleted)).toBe(true);
    await batched.execute("redo");
    expect(shape(batched).points).toEqual(expected.points);
    await batched.execute("ui.pointer", { phase: "down", x: 20, y: 20 }, owner);
    await batched.execute("ui.pointer_moves", { moves: [{ x: 30, y: 30 }, { x: 40, y: 20 }] }, owner);
    await batched.execute("cancel_gesture", {}, owner);
    expect(batched.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([actual.id]);
  } finally { individual.dispose(); batched.dispose(); }
});

test("chunks validate before mutation and reject foreign ownership, stale revisions and ended strokes", async () => {
  const store = await start();
  try {
    const before = structuredClone(store.document), revision = store.revision;
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 320, y: 300 }] }, { clientId: "other" }), { code: "BUSY" });
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 320, y: 300 }], expectedRevision: revision - 1 }, owner), { code: "REVISION_CONFLICT" });
    for (const moves of [[], [{ x: 320, y: 300 }, { x: 330, y: Infinity }], Array.from({ length: 65 }, () => ({ x: 320, y: 300 })), [{ phase: "up", x: 320, y: 300 }]]) {
      await assert.rejects(store.execute("ui.pointer_moves", { moves }, owner), { code: "INVALID_PARAMS" });
    }
    expect(store.document).toEqual(before);
    expect(store.revision).toBe(revision);
    await store.execute("ui.pointer", { phase: "up", x: 320, y: 300 }, owner);
    const ended = structuredClone(store.document);
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 330, y: 300 }] }, owner), { code: "BUSY" });
    expect(store.document).toEqual(ended);
    expect(commandManifest().find(command => command.name === "canvas_input")?.inputSchema.type).toBe("object");
  } finally { store.dispose(); }
});
