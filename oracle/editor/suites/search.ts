/** Finding text on the canvas. */
import { API } from "../../helpers/api";
import { act, fireEvent } from "../../test-utils";
import { searchPanel } from "../panels";
import { moves, randomCases, randomScene, textAt } from "../random";
import { inOrder, picked } from "../scenes";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "../../../types";
import type { Case, Recorder } from "../recorder";
import type { Move } from "../random";

const { click, drag, undo, redo } = moves;
const watch: Case["watch"] = searchPanel;
/** How long the panel waits before it looks. */
const PAUSE = 350;

// jsdom has none.
HTMLElement.prototype.scrollIntoView = () => {};

const field = () => document.querySelector<HTMLInputElement>(".layer-ui__search input");
const search = (r: Recorder, input: { [key: string]: unknown }, play: () => void) => r.step({ do: "search", ...input }, play);
const query = (r: Recorder, text: string) => search(r, { query: text }, () => { fireEvent.change(field()!, { target: { value: text } }); });
const find = async (r: Recorder, text: string) => { await query(r, text); await r.wait(PAUSE); };
const go = async (r: Recorder, to: "next" | "previous", by: "key" | "button" = "key") => {
  const buttons = document.querySelectorAll<HTMLElement>(".result-nav-btn");
  await search(r, { go: to }, () => {
    if (by === "key") fireEvent.keyDown(field()!, { key: to === "next" ? "Enter" : "ArrowUp" });
    else if (buttons.length) fireEvent.click(buttons[to === "next" ? 0 : 1]!);
  });
  // The canvas glides to the match.
  await r.wait(120);
  await r.wait(400);
};
const pickResult = async (r: Recorder, i: number) => {
  await search(r, { focus: i }, () => { fireEvent.click(document.querySelectorAll(".layer-ui__result-item")[i]!); });
  await r.wait(400);
};
const open = (r: Recorder) => r.press("f", { mods: "ctrl" });

/** The field keeps its words for the next time it opens, which would be the next case. */
const forget = async (r: Recorder) => {
  if (!field()) await open(r);
  await find(r, "");
};

const about = (name: string, elements: () => ExcalidrawElement[], script: Case["script"], state: Partial<AppState> = {}): Case =>
  ({ name, script, setup: () => ({ elements: elements(), state: state as any }) });

const frame = (id: string, x: number, y: number, name: string | null, width = 300) =>
  API.createElement({ type: "frame", id, x, y, width, height: 200, name } as any);
const wrapped = (id: string, x: number, y: number, originalText: string, text: string, more: object = {}) =>
  textAt(id, x, y, text, { originalText, autoResize: false, ...more } as any);

const LONG = "The quick brown fox jumps over the lazy dog and then test the quick test of a fox once more";

const library = () => inOrder([
  textAt("one", 200, 500, "test one"),
  textAt("two", 200, 300, "Test two\nand a TEST in the next line"),
  textAt("in-the-middle", 500, 300, "short\na longer line with test in it\nend", { textAlign: "center" } as any),
  textAt("to-the-right", 500, 500, "short\na longer line with test in it\nend", { textAlign: "right", angle: 0.4 } as any),
  wrapped("narrow", 900, 300, LONG, "The quick\nbrown fox\njumps over\nthe lazy dog\nand then test\nthe quick\ntest of a\nfox once\nmore"),
  wrapped("mid", 900, 600, "first second  third", "first\nsecond\nthird", { textAlign: "center", width: 200 }),
  textAt("small", 200, 700, "tiny test", { fontSize: 6 } as any),
  textAt("far", 3000, 2500, "a test far away", { fontSize: 36, fontFamily: 6 } as any),
  textAt("huge", -4000, 200, "a very large test in a very long line that cannot be seen at once", { fontSize: 90 } as any),
  frame("named", 1000, 100, "Frame: name test for frame, yes, frame!"),
  frame("narrow-frame", 200, 60, "a test that is longer than its frame", 60),
  frame("default", 600, 60, null),
  frame("low", 2500, 1500, "low frame test"),
  textAt("gone", 200, 400, "test deleted", { isDeleted: true } as any),
]);

const letters = () => inOrder([
  wrapped("lines", 200, 200, "test text split into multiple lines", "t\ne\ns\nt \nt\ne\nx\nt \ns\np\nli\nt \ni\nn\nt\no\nm\nu\nlt\ni\np\nl\ne \nli\nn\ne\ns"),
  textAt("regex", 400, 200, "a.b*c (d) [e] {f} ^g$ h|i \\j - k+l?"),
  textAt("accents", 400, 300, "Ärger ärger ÉCOLE école straße STRASSE ſ s K k ı i İ"),
  textAt("greek", 400, 400, "Σίσυφος σίγμα ΤΕΛΟΣ τελος"),
  textAt("emoji", 400, 500, "one 👩‍💻 two 👍🏽 three 👍 four"),
  textAt("spaces", 400, 600, "  many   spaces\there  and\n\n\nthere  "),
  textAt("aaa", 400, 700, "aaaaaaa aaa"),
  textAt("wide", 800, 700, "漢字かな交じり文 漢字"),
]);

const scripted: Case[] = [
  about("walk through the matches", library, async r => {
    await open(r);
    await find(r, "test");
    for (let i = 0; i < 6; i++) await go(r, "next");
    for (let i = 0; i < 9; i++) await go(r, "previous", i % 2 ? "button" : "key");
    await go(r, "next", "button");
    await pickResult(r, 3);
    await pickResult(r, 3);
    await pickResult(r, 0);
    await r.press("Escape");
    await r.wait(400);
  }),
  about("the matches of words", library, async r => {
    await open(r);
    for (const text of ["quick", "e", "fox jumps over the lazy", "second  third", "first second", "in it end", "frame", " frame ", "Frame", "zzz", "", "   ", "test the quick test of a fox once more", "more"]) {
      await find(r, text);
      await go(r, "next");
    }
  }),
  about("the matches of letters", letters, async r => {
    await open(r);
    for (const text of ["test", "ext spli", "t", ".", "b*c", "(d)", "[e]", "{f}", "^g$", "h|i", "\\j", "-", "k+l?", "ä", "É", "ß", "ss", "s", "ſ", "k", "K", "ı", "i", "İ", "σ", "ς", "Σ", "👍", "🏽", "👩", "two 👍", "many   spaces", "spaces\there", "there", "aa", "aaa", "漢字", "交"]) await find(r, text);
  }),
  about("typing before it looks", library, async r => {
    await open(r);
    await query(r, "t");
    await r.wait(200);
    await query(r, "te");
    await r.wait(349);
    await query(r, "tes");
    await go(r, "next");
    await r.wait(1);
    await r.wait(400);
    // The list goes on with what it has.
    await query(r, "too");
    await go(r, "next");
    await go(r, "next");
    await go(r, "previous");
  }),
  about("the keys of the panel", library, async r => {
    await open(r);
    await open(r);
    await find(r, "test");
    await r.press("ArrowDown");
    await go(r, "next");
    await r.setState({ openPopup: "elementStroke" } as any);
    await r.press("Escape");
    await r.press("Escape");
    await r.wait(400);
    // The words are still there, and are looked for again.
    await open(r);
    await r.wait(400);
    await go(r, "next");
    await r.press("Escape");
  }),
  about("open with the action", library, async r => {
    await r.action("searchMenu");
    await find(r, "fox");
    await r.setState({ openSidebar: { name: "default", tab: "library" } } as any);
    await r.wait(400);
    await r.setState({ openSidebar: { name: "default", tab: "search" } } as any);
    await r.wait(400);
    await r.setState({ openSidebar: null });
    await r.wait(400);
  }),
  about("zoomed far out", library, async r => {
    await open(r);
    await find(r, "test");
    for (let i = 0; i < 8; i++) await go(r, "next");
  }, { zoom: { value: 0.2 }, scrollX: 3000, scrollY: 1000 } as any),
  about("zoomed far in", library, async r => {
    await open(r);
    await find(r, "test");
    for (let i = 0; i < 8; i++) await go(r, "next");
    await find(r, "tiny");
    await go(r, "previous");
  }, { zoom: { value: 3 }, scrollX: -150, scrollY: -250 } as any),
  about("in view mode", library, async r => {
    await open(r);
    await find(r, "test");
    await go(r, "next");
    await r.press("Escape");
  }, { viewModeEnabled: true }),
  about("a drawing that changes", library, async r => {
    await open(r);
    await find(r, "test");
    await go(r, "next");
    await r.setState({ selectedElementIds: picked(r.elements.find(x => x.type === "text" && x.text === "test one")!.id) as any });
    await r.wait(400);
    await r.press("ArrowUp", { mods: "shift" });
    await r.wait(400);
    await go(r, "next");
    await r.press("Delete");
    await r.wait(400);
    await go(r, "next");
    await r.action("undo");
    await r.wait(400);
  }),
];

const WORDS = ["a", "e", "te", "text", "note", "frame", "label", "two", "in", "o", "1"];
const findAny: Move = async (r, rng) => { if (field()) await find(r, rng.pick(WORDS.filter(word => word !== field()!.value))); };
const goAny: Move = async (r, rng) => { if (field()) await go(r, rng.pick(["next", "previous"] as const), rng.pick(["key", "button"] as const)); };
const pickAny: Move = async (r, rng) => {
  const count = document.querySelectorAll(".layer-ui__result-item").length;
  if (count) await pickResult(r, rng.int(0, count - 1));
};
const toggle = async (r: Recorder) => { await (field() ? r.press("Escape") : open(r)); await r.wait(400); };
/** With the panel closed. Upstream looks again only after some changes, and we after all; see `search.blood`. */
const apart = (move: Move): Move => async (r, rng) => {
  if (field()) await toggle(r);
  await move(r, rng);
  await toggle(r);
};
const remove: Move = r => r.press("Delete");

export const cases: Case[] = [
  ...scripted,
  ...randomCases("look for", 10, 12, rng => ({
    elements: randomScene(rng, { count: rng.int(5, 10), labels: true, texts: true, notes: true, groups: true, frames: true, rotated: true, fractions: true }),
    state: { openSidebar: { name: "default", tab: "search" } } as any,
  }), [findAny, findAny, goAny, goAny, goAny, pickAny, click, apart(drag), apart(undo), apart(redo), apart(remove), toggle]),
].map(one => ({ ...one, watch, script: async r => { await one.script(r); await forget(r); } }));
