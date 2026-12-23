import { cases as all } from "./lines";
import type { Case } from "../recorder";
const one = all.find(c => c.name === "draw among shapes 11")!;
export const cases: Case[] = [{ ...one, name: "x", script: async r => {
  const app = r.h.app as any;
  const orig = app.selectionTool.getTransformHandleAt;
  app.selectionTool.getTransformHandleAt = (...a: any[]) => { const v = orig.apply(app.selectionTool, a); if (r.steps.length >= 16 && r.steps.length < 18) console.log("HANDLE", r.steps.length, v, a[1], a[2], a[3], JSON.stringify(r.h.state.selectedLinearElement?.hoverPointIndex)); return v; };
  await one.script(r);
} }];
