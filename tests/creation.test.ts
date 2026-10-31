import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";

test("creation preserves extensions by resolved ID through generated labels and one undo step", async () => {
  const store = new DocumentStore();
  try {
    const result = await store.execute("create_elements", { elements: [
      { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80,
        label: { id: "left-label", text: "Bound label" }, futureProperty: { source: "left" } },
      { id: "right", type: "ellipse", x: 200, y: 0, width: 120, height: 80, futureProperty: { source: "right" } },
      { type: "text", x: 0, y: 160, text: "Measured", width: 999, fontSize: 20, futureProperty: { source: "anonymous" } },
    ] }) as { ids: string[] };
    const anonymous = result.ids.find(id => !["left", "left-label", "right"].includes(id));
    if (!anonymous) throw new Error("Creation did not return an ID for the anonymous text");
    const verify = () => {
      const live = store.document.elements.filter(element => !element.isDeleted);
      expect(live).toHaveLength(4);
      expect(live.find(element => element.id === "left")).toHaveProperty("futureProperty", { source: "left" });
      expect(live.find(element => element.id === "right")).toHaveProperty("futureProperty", { source: "right" });
      const text = live.find(element => element.id === anonymous)!;
      expect(text).toHaveProperty("futureProperty", { source: "anonymous" });
      expect(text.width).toBeLessThan(999);
      expect(live.find(element => element.id === "left-label")).not.toHaveProperty("futureProperty");
      expect(live.find(element => element.id === "left-label")).toMatchObject({ type: "text", containerId: "left", originalText: "Bound label" });
    };
    expect(new Set(result.ids)).toEqual(new Set(["left", "left-label", "right", anonymous]));
    expect(store.ui.selectedIds).toEqual(["left", "right", anonymous]);
    verify();
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]);
    await store.execute("redo");
    verify();
  } finally { store.dispose(); }
});
