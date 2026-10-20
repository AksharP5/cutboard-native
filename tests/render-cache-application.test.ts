import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { PreferencesStore } from "../engine/preferences";

test("metadata and default-style updates cannot promote an unrendered scene to the current revision", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-render-cache-"));
  try {
    const preferences = new PreferencesStore(directory), store = new DocumentStore(undefined, { preferences });
    await store.snapshot();
    await store.execute("create_elements", { elements: [{ id: "rectangle", type: "rectangle", x: 100, y: 100, width: 100, height: 100 }] });
    store.setAssetCatalogRevision("catalog");
    store.setLibraryRevision("library");
    store.preferencesFailed(new Error("fixture"));
    await preferences.update({ currentItemStrokeColor: "#ff0000" });
    await store.refreshPreferences();
    await store.execute("set_interface", { statsOpen: true });
    const rendered = await store.snapshot();
    expect(rendered.layers?.map(layer => layer.id)).toEqual(["rectangle"]);
    expect(store.ui.style.strokeColor).toBe("#ff0000");
    await store.execute("set_interface", { statsOpen: false });
    expect((await store.snapshot()).layers?.[0]).toBe(rendered.layers?.[0]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
