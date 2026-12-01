import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { FONT_FAMILY } from "@excalidraw/common";
import { actionManifest } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { parseDocument, serializeDocument } from "../engine/files";
import { fontFamilySchema, elementFieldsSchema } from "../engine/protocol";
import { convertToExcalidrawElements, isTextElement, restoreElements } from "../engine/upstream";

test("font command schemas and action discovery derive numeric IDs from the source font catalog", async () => {
  const families = Object.values(FONT_FAMILY);
  for (const fontFamily of families) expect(elementFieldsSchema.parse({ fontFamily }).fontFamily).toBe(fontFamily);
  for (const value of [4, 999, 0, -1, 1.5, "6", null]) expect(fontFamilySchema.safeParse(value).success).toBe(false);
  const action = (await actionManifest()).find(action => action.name === "changeFontFamily");
  expect(action?.dataSchema).toMatchObject({ properties: { currentItemFontFamily: { type: "number", enum: families } } });
});

test("invalid font commands preserve scene, defaults, revision and redo without asynchronous font failures", async () => {
  const child = Bun.spawn([process.execPath, "-e", String.raw`
    import { isDeepStrictEqual } from "node:util";
    import { FONT_FAMILY } from "@excalidraw/common";
    import { DocumentStore } from "./engine/document";
    const asynchronous = [];
    process.on("unhandledRejection", error => asynchronous.push(String(error)));
    const store = new DocumentStore();
    await store.execute("create_elements", {elements:[{id:"text",type:"text",text:"Font boundary",x:0,y:0}]});
    const accepted = [];
    for (const fontFamily of Object.values(FONT_FAMILY)) {
      await store.execute("create_elements",{elements:[{id:"family-"+fontFamily,type:"text",text:"Family",x:0,y:100,fontFamily}]});
      await store.execute("select",{ids:["text"]});
      await store.execute("update_elements",{updates:[{id:"text",fields:{fontFamily}}]});
      await store.execute("set_style",{style:{fontFamily}});
      await store.execute("run_action",{name:"changeFontFamily",data:{currentItemFontFamily:fontFamily}});
      accepted.push(fontFamily);
    }
    await store.execute("update_elements",{updates:[{id:"text",fields:{fontFamily:6}}]});
    await store.execute("undo");
    const state = () => ({document:store.document,ui:store.ui,revision:store.revision,dirty:store.dirty});
    const before = structuredClone(state()), rejected = [];
    for (const fontFamily of [4,999]) {
      for (const [method,params] of [
        ["create_elements",{elements:[{id:"invalid",type:"text",text:"No",x:0,y:0,fontFamily}]}],
        ["create_elements",{elements:[{id:"invalid",type:"rectangle",x:0,y:0,width:100,height:80,label:{text:"No",fontFamily}}]}],
        ["create_elements",{elements:[{id:"invalid",type:"arrow",x:0,y:0,width:100,height:80,start:{type:"text",text:"No",fontFamily}}]}],
        ["update_elements",{updates:[{id:"text",fields:{fontFamily}}]}],
        ["set_style",{style:{fontFamily}}],
        ["add_text",{text:"No",style:{fontFamily}}],
        ["run_action",{name:"changeFontFamily",data:{currentItemFontFamily:fontFamily}}],
        ["run_action",{name:"changeFontFamily",data:{currentItemFontFamily:5,currentHoveredFontFamily:fontFamily}}],
        ["batch",{commands:[{method:"create_elements",params:{elements:[{id:"temporary",type:"rectangle",x:0,y:0,width:80,height:60}]}},{method:"update_elements",params:{updates:[{id:"text",fields:{fontFamily}}]}}]}],
      ]) {
        try { await store.execute(method,params); rejected.push({method,rejected:false}); }
        catch(error) { rejected.push({method,rejected:true,unchanged:isDeepStrictEqual(state(),before)}); }
      }
    }
    const redo = await store.execute("redo");
    await Bun.sleep(50);
    console.log(JSON.stringify({accepted,rejected,asynchronous,redo,finalFont:store.document.elements.find(element=>element.id==="text").fontFamily}));
    process.exit(0);
  `], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  const result = JSON.parse(stdout) as { accepted: number[]; rejected: { method: string; rejected: boolean; unchanged?: boolean }[]; asynchronous: string[]; redo: { changed: boolean }; finalFont: number };
  expect(result.accepted).toEqual(Object.values(FONT_FAMILY)); expect(result.rejected).toHaveLength(18);
  expect(result.rejected.filter(outcome => !outcome.rejected || !outcome.unchanged)).toEqual([]);
  expect(result.asynchronous).toEqual([]); expect(result.redo.changed).toBe(true); expect(result.finalFont).toBe(6);
});

test("persisted unknown and legacy font families retain actual source migration behavior", () => {
  const text = convertToExcalidrawElements([{ id: "text", type: "text", x: 0, y: 0, text: "Imported font" }], { regenerateIds: false })[0]!;
  for (const fields of [{ fontFamily: 4 }, { fontFamily: 999 }, { fontFamily: "google:Roboto" }, { fontFamily: "Unresolved Legacy Face" }, { font: "20px UnrecognizedLegacyFont" }]) {
    const input = { ...text, ...fields };
    const source = restoreElements([input as NonNullable<Parameters<typeof restoreElements>[0]>[number]], null, { repairBindings: true })[0]!;
    const restored = parseDocument({ type: "excalidraw", elements: [input] }).elements[0]!;
    if (!isTextElement(source) || !isTextElement(restored)) throw new Error("Expected imported text");
    expect([restored.fontFamily, restored.fontSize, restored.lineHeight, restored.originalText]).toEqual([source.fontFamily, source.fontSize, source.lineHeight, source.originalText]);
  }
});

test("imported provider fonts render locally and survive clipboard, edits, undo and re-export", async () => {
  const fontFamily = "google:Roboto";
  const [element] = convertToExcalidrawElements([{ id: "text", type: "text", x: 30, y: 30, text: "Provider font" }], { regenerateIds: false });
  const document = parseDocument({ type: "excalidraw", elements: [{ ...element, fontFamily }] });
  const store = new DocumentStore(document);
  const { layers } = await store.snapshot();
  expect(layers).toHaveLength(1);
  expect(layers?.[0]?.svg).toContain("<path");
  await store.execute("select", { ids: ["text"] });
  await store.execute("run_action", { name: "changeOpacity", data: 75 });
  expect(store.document.elements[0]).toMatchObject({ opacity: 75, fontFamily });
  const { text } = await store.execute("copy") as { text: string };
  await store.execute("paste", { text, x: 180, y: 130 });
  expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(2);
  await store.execute("undo");
  const saved = parseDocument(JSON.parse(serializeDocument(store.document.elements, store.document.appState, store.document.files)));
  const live = saved.elements.filter(element => !element.isDeleted);
  expect(live).toHaveLength(1);
  expect(live[0]).toMatchObject({ opacity: 75, fontFamily });
});
