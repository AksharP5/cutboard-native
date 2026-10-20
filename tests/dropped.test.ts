import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectDroppedFile } from "../engine/dropped";
import { exportDocument } from "../engine/files";
import { convertToExcalidrawElements } from "../engine/upstream";

test("dropped editable images open scenes while plain images remain insertable", async () => {
  const directory=await mkdtemp(join(tmpdir(),"cutboard-drop-"));
  try {
    const elements=convertToExcalidrawElements([{type:"rectangle",x:0,y:0,width:100,height:50}]);
    for (const format of ["png","svg"] as const) {
      const path=join(directory,`scene.${format}`);
      await exportDocument({elements,files:{},appState:{exportEmbedScene:true},format,path});
      expect(await inspectDroppedFile(path)).toEqual({kind:"scene",path});
      await exportDocument({elements,files:{},appState:{exportEmbedScene:false},format,path});
      expect(await inspectDroppedFile(path)).toEqual({kind:"image",path});
    }
    const library=join(directory,"items.excalidrawlib");
    await Bun.write(library,JSON.stringify({type:"excalidrawlib",version:2,libraryItems:[{id:"saved",status:"unpublished",created:0,elements}]}));
    expect(await inspectDroppedFile(library)).toEqual({kind:"library",path:library});
    const corrupted=join(directory,"corrupt.svg");
    await Bun.write(corrupted,'<svg xmlns="http://www.w3.org/2000/svg"><!-- payload-type:application/vnd.excalidraw+json --></svg>');
    await expect(inspectDroppedFile(corrupted)).rejects.toThrow("INVALID");
    await expect(inspectDroppedFile(directory)).rejects.toThrow("file");
  } finally {await rm(directory,{recursive:true,force:true});}
});
