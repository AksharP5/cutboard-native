/** Links of elements and embeds: `tests/embeddable.test.tsx` of upstream, and the branches of the popup and the icon. */
import { getLinkHandleFromCoords } from "../../../components/hyperlink/helpers";
import { getElementAbsoluteCoords } from "@excalidraw/element";

import { box, inWorld, one, outside } from "../outside";
import { moves, onScreen, randomCases, randomScene } from "../random";

import type { Part } from "../outside";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "../../../types";
import type { Move, Rng } from "../random";
import type { Case, Recorder } from "../recorder";

const page = "https://example.com/page";
const linked = (id: string, x: number, y: number, link: string | null, more: Partial<Part> = {}) => box(id, x, y, { width: 100, height: 80, link, ...more } as Partial<Part>);
const embed = (id: string, x: number, y: number, link: string | null) => linked(id, x, y, link, { type: "embeddable", width: 360, height: 240 } as Partial<Part>);

/** The middle of the icon of a link, on the screen. */
const iconOf = (r: Recorder, element: ExcalidrawElement): [number, number] => {
  const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, r.h.app.scene.getNonDeletedElementsMap());
  const [x, y, width, height] = getLinkHandleFromCoords([x1, y1, x2, y2], element.angle, r.h.state);
  return onScreen(r, x + width / 2, y + height / 2).map(Math.round) as [number, number];
};
const icon = (r: Recorder, id: string) => iconOf(r, r.elements.find(element => element.id === id)!);

const LINKS = [page, "http://localhost:3000/?element=n0", "http://localhost:3000/other", "mailto:a@b.c", "", "example.com"];

const visitIcon: Move = async (r, rng) => {
  const all = r.elements.filter(element => element.link);
  if (!all.length) return;
  const [x, y] = iconOf(r, rng.pick(all));
  const near = [x + rng.int(-14, 14), y + rng.int(-14, 14)] as const;
  if (rng.chance(0.5)) return void (await r.click(...near));
  await r.move(...near, { wait: 100 });
  await r.wait(400);
};
const edit: Move = async (r, rng) => {
  const o = outside(r);
  const selected = Object.keys(r.h.state.selectedElementIds);
  if (selected.length !== 1) return;
  await o.action("hyperlink");
  if (r.h.state.showHyperlinkPopup === "editor") await o.link("type", rng.pick(LINKS), selected[0]);
};
const wander: Move = async (r, rng) => {
  await r.move(rng.int(60, 1340), rng.int(60, 840), { wait: 100 });
  if (rng.chance(0.5)) await r.wait(600);
};
const linkedScene = (rng: Rng) => randomScene(rng, { rotated: rng.chance(0.5), groups: rng.chance(0.3), frames: rng.chance(0.3), locked: rng.chance(0.3) })
  .map(element => (rng.chance(0.6) ? { ...element, link: rng.pick(LINKS) || null } : element));

export const cases: Case[] = [
  one("a new link, changed and removed", async (o, r) => {
    await o.action("hyperlink");
    await o.link("type", "example.com/new", "a");
    await o.link("edit");
    await o.link("type", "  https://example.com/<b>\"x\"  ", "a");
    await o.link("remove", "", "a");
    await r.press("z", { mods: "ctrl" });
    await r.press("k", { mods: "ctrl" });
    await r.press("k", { mods: "ctrl" });
  }, [linked("a", 300, 300, null)], { selectedElementIds: { a: true } }),
  one("no link is given", async o => {
    await o.action("hyperlink");
    await o.link("type", "   ", "a");
    await o.link("edit");
    await o.link("type", "javascript:alert(1)", "a");
  }, [linked("a", 300, 300, null)], { selectedElementIds: { a: true } }),
  one("the shortcut needs one element", async (_, r) => {
    await r.press("k", { mods: "ctrl" });
    await r.press("a", { mods: "ctrl" });
    await r.press("k", { mods: "ctrl" });
  }, [linked("a", 300, 300, null), linked("b", 500, 300, page)]),
  one("the popup comes with the selection and goes with the pointer", async (_, r) => {
    await r.click(301, 340);
    await r.move(320, 250, { wait: 100 });
    await r.wait(600);
    await r.move(900, 700, { wait: 100 });
    await r.wait(300);
    await r.move(350, 340, { wait: 100 });
    await r.wait(600);
    await r.move(900, 700, { wait: 100 });
    await r.wait(499);
    await r.wait(2);
    await r.click(301, 340);
    await r.click(501, 340);
    await r.click(800, 800);
  }, [linked("a", 300, 300, page), linked("b", 500, 300, null)]),
  one("the popup stays when the pointer leaves the page of an embed", async (_, r) => {
    await r.click(301, 320);
    await r.move(480, 420, { wait: 100 });
    await r.move(900, 700, { wait: 100 });
    await r.wait(700);
    await r.move(910, 700, { wait: 100 });
    await r.wait(700);
  }, [embed("e", 300, 300, "https://vimeo.com/123456789")]),
  one("the popup stays while the view moves", async (_, r) => {
    await r.click(301, 340);
    await r.click(...icon(r, "b"));
    await r.move(900, 700, { wait: 100 });
    // Two waits: React draws at the end of each, where a browser has it draw every frame.
    await r.wait(300);
    await r.wait(700);
  }, [linked("a", 300, 300, page), linked("b", 500, 300, "http://localhost:3000/?element=c"), box("c", 700, 400)]),
  one("the tooltip stays when its element is undone", async (o, r) => {
    await o.action("duplicateSelection");
    await r.click(900, 800);
    await r.move(...iconOf(r, r.elements.at(-1)!), { wait: 100 });
    await r.wait(400);
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl" });
    await r.move(900, 700, { wait: 100 });
  }, [linked("a", 300, 300, page)], { selectedElementIds: { a: true } }),
  one("the icon tells and opens the link", async (_, r) => {
    const [x, y] = icon(r, "a");
    await r.move(x, y, { wait: 100 });
    await r.wait(299);
    await r.wait(2);
    await r.click(x, y);
    await r.move(x + 200, y + 200, { wait: 100 });
    await r.drag([[x, y], [x + 60, y + 60]]);
    await r.press("z", { mods: "ctrl" });
    await r.click(x, y, { mods: "ctrl" });
  }, [linked("a", 300, 300, page)]),
  one("the icon under another element", async (_, r) => {
    const [x, y] = icon(r, "a");
    await r.move(x, y, { wait: 100 });
    await r.wait(400);
    await r.click(x, y);
  }, [linked("a", 300, 300, page), box("over", 350, 200, { width: 200, height: 200, backgroundColor: "#ffc9c9" })]),
  one("turned, zoomed and scrolled", async (_, r) => {
    const [x, y] = icon(r, "a");
    await r.move(x, y, { wait: 100 });
    await r.wait(400);
    await r.click(x, y);
  }, [linked("a", 300, 300, page, { angle: 0.8 })], { zoom: { value: 2 }, scrollX: -100, scrollY: -40 } as Partial<AppState>),
  one("in view mode all of the element is the link", async (_, r) => {
    await r.move(350, 340, { wait: 100 });
    await r.wait(400);
    await r.click(350, 340);
    await r.click(900, 340);
    await r.drag([[350, 340], [420, 400]]);
  }, [linked("a", 300, 300, page)], { viewModeEnabled: true }),
  one("a link to an element goes there", async (_, r) => {
    const [x, y] = icon(r, "a");
    await r.move(x, y, { wait: 100 });
    await r.wait(400);
    await r.click(x, y);
    await r.wait(700);
  }, [linked("a", 300, 300, "http://localhost:3000/?element=far"), box("far", 4000, 2500, { width: 900, height: 700 })]),
  one("a link to a group, and to nobody", async (_, r) => {
    await r.click(...icon(r, "a"));
    await r.wait(700);
    await r.press("0", { mods: "ctrl" });
    await r.click(...icon(r, "b"));
    await r.wait(700);
  }, [linked("a", 300, 300, "http://localhost:3000/?element=g9"), linked("b", 500, 300, "http://localhost:3000/?element=nobody"),
    box("far", 2000, 1500, { groupIds: ["g9"] }), box("near", 1800, 1500, { groupIds: ["g9"] })]),
  one("copies links to elements and groups", async (o, r) => {
    await o.action("copyElementLink");
    await r.press("a", { mods: "ctrl" });
    await o.action("copyElementLink");
    await r.click(501, 340);
    await o.action("copyElementLink");
  }, [linked("a", 300, 300, null), box("b", 500, 300, { groupIds: ["g"] }), box("c", 600, 300, { groupIds: ["g"] })], { selectedElementIds: { a: true } }),
  one("picks the element to link to", async (o, r) => {
    await o.action("linkToElement");
    await r.click(501, 325);
    await o.confirmTarget();
    await r.click(301, 325);
    await o.action("linkToElement");
    await r.click(501, 325);
    await o.cancelTarget();
    await r.click(301, 325);
    await o.action("linkToElement");
    await o.confirmTarget("");
    await r.press("z", { mods: "ctrl" });
  }, [linked("a", 300, 300, null), box("b", 500, 300)], { selectedElementIds: { a: true } }),
  one("an embed gets its page", async (o, r) => {
    await o.action("hyperlink");
    await o.link("type", "https://www.youtube.com/watch?v=gkGMXY0wekg", "e");
    await o.link("edit");
    await o.link("type", "https://vimeo.com/123456789", "e");
    await o.link("edit");
    await o.link("type", "https://nowhere.example", "e");
    await o.link("edit");
    await o.link("type", "https://www.youtube.com/shorts/abcdefghijk", "e");
    await o.link("edit");
    await o.link("type", "", "e");
    await r.press("z", { mods: "ctrl" });
  }, [embed("e", 300, 300, null)], { selectedElementIds: { e: true } }),
  one("the tool draws an embed that asks for its page", async (o, r) => {
    await r.tool("embeddable");
    await r.drag([[300, 300], [500, 400], [700, 520]]);
    await o.link("type", "https://vimeo.com/123456789", r.elements[0]!.id);
    await r.press("z", { mods: "ctrl" });
  }),
  ...[false, true].map(viewModeEnabled => one(`an embed is hovered and used${viewModeEnabled ? " in view mode" : ""}`, async (_, r) => {
    await r.move(480, 420, { wait: 100 });
    await r.move(310, 310, { wait: 100 });
    await r.click(480, 420);
    await r.wait(150);
    await r.move(490, 430, { wait: 100 });
    await r.click(900, 800);
    await r.doubleClick(480, 420);
    await r.wait(150);
    await r.press("Escape");
    await r.click(480, 420, { mods: "ctrl" });
    await r.wait(150);
    await r.drag([[480, 420], [560, 470]]);
  }, [embed("e", 300, 300, "https://vimeo.com/123456789")], { viewModeEnabled })),
  one("a slow press on an embed selects it", async (_, r) => {
    await r.move(480, 420, { wait: 500 });
    await r.down(480, 420);
    await r.up(480, 420, { wait: 400 });
    await r.wait(150);
  }, [embed("e", 300, 300, "https://vimeo.com/123456789")]),
  one("the link icon starts and stops responding without moving the shape", async (o, r) => {
    const [x, y] = icon(r, "a");
    await r.move(x, y, { wait: 100 });
    await r.click(301, 340);
    await o.action("hyperlink");
    await o.link("type", page, "a");
    await r.click(900, 700);
    await r.move(x, y, { wait: 100 });
    await r.wait(400);
    await r.click(301, 340);
    await o.link("remove", "", "a");
    await r.click(900, 700);
    await r.move(x, y, { wait: 100 });
    await r.wait(400);
  }, [linked("a", 300, 300, null)]),
  ...randomCases("links", 80, 14, rng => ({ elements: linkedScene(rng), state: { viewModeEnabled: rng.chance(0.1) } }), [
    visitIcon, visitIcon, visitIcon, edit, edit, wander, wander, moves.click, moves.drag, moves.box, moves.undo, moves.redo, moves.escape,
  ]).map(inWorld),
];
