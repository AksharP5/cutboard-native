import { syncInvalidIndices } from "@excalidraw/element";

import { API } from "../../helpers/api";

import { outside, pngFile, watch } from "../outside";

import type { Case } from "../recorder";

export const cases: Case[] = [
  {
    name: "copy and paste",
    watch, inWorld: true,
    setup: () => ({ elements: syncInvalidIndices([API.createElement({ type: "rectangle", id: "a", x: 100, y: 100, width: 80, height: 60 })]), state: { selectedElementIds: { a: true } } }),
    async script(r) {
      const o = outside(r);
      const text = await o.copy();
      await r.move(500, 400);
      await o.paste({ text });
      await o.paste({ text: "hello\nworld" });
      await o.toastButton();
      await o.paste({ files: [pngFile(300, 200), pngFile(2000, 1000)] });
      await o.action("copyAsPng");
      await o.action("saveFileToDisk", { path: "/home/x.excalidraw" });
    },
  },
];
