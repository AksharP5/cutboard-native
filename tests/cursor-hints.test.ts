import { expect, jest, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { positionElementBesideCursor } from "@excalidraw/excalidraw/components/positionElementBesideCursor";
import { NativeCursorHints, CURSOR_HINT_DURATION, CURSOR_HINT_FADE_DURATION, CURSOR_HINT_GAP } from "../engine/cursor-hints";
import { generateCursorHintLifecycle } from "../scripts/cursor-hint-lifecycle";

test("checked lifecycle is the exact current source effect and rejects changed lifecycle dependencies", async () => {
  const source = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/CursorHint.tsx", import.meta.url)).text();
  const generated = await Bun.file(new URL("../engine/cursor-hint-lifecycle.generated.ts", import.meta.url)).text();
  expect(generated).toBe(generateCursorHintLifecycle(source));
  expect(() => generateCursorHintLifecycle(source.replace("[nonce, setHint]", "[nonce, app, setHint]"))).toThrow("lifecycle dependencies changed");
});

test("actual controller suppresses unknown pointers, uses source icons and preserves letter cooldown/digit and cycle bypasses", async () => {
  let changes = 0;
  const hints = await NativeCursorHints.create(() => changes++);
  const { CURSOR_HINT_COOLDOWN } = await import("@excalidraw/excalidraw/components/CursorHint");
  const { sharpArrowIcon, roundArrowIcon, elbowArrowIcon, LineIcon } = await import("@excalidraw/excalidraw/components/icons");
  jest.useFakeTimers({ now: 100_000 });
  try {
    hints.arrowTypeCycled("round");
    hints.toolShortcut("line", "digit", "round");
    expect(hints.snapshot()).toBeNull();
    expect(changes).toBe(0);

    hints.pointerMove({ x: 40, y: 60 });
    hints.toolShortcut("arrow", "letter", "round");
    expect(hints.snapshot()?.svg).toBe(renderToStaticMarkup(roundArrowIcon));
    const first = hints.snapshot();
    hints.toolShortcut("line", "letter", "sharp");
    expect(hints.snapshot()).toEqual(first);
    expect(changes).toBe(1);

    hints.toolShortcut("line", "digit", "round");
    expect(hints.snapshot()?.svg).toBe(renderToStaticMarkup(LineIcon));
    for (const [type, icon] of [["sharp", sharpArrowIcon], ["round", roundArrowIcon], ["elbow", elbowArrowIcon]] as const) {
      hints.arrowTypeCycled(type);
      expect(hints.snapshot()?.svg).toBe(renderToStaticMarkup(icon));
    }
    expect(changes).toBe(5);
    hints.pointerDown();
    hints.toolShortcut("line", "letter", "round");
    expect(hints.snapshot()).toBeNull();
    jest.advanceTimersByTime(CURSOR_HINT_COOLDOWN);
    hints.toolShortcut("line", "letter", "round");
    expect(hints.snapshot()?.svg).toBe(renderToStaticMarkup(LineIcon));
  } finally {
    hints.dispose();
    jest.useRealTimers();
  }
});

test("source effect replacement restarts fade/hide, pointer-down dismisses, and disposal leaves no timers or resurrection", async () => {
  const seen: ReturnType<NativeCursorHints["snapshot"]>[] = [];
  const hints = await NativeCursorHints.create(() => seen.push(hints.snapshot()));
  hints.pointerMove({ x: 80, y: 90 });
  jest.useFakeTimers({ now: 100_000 });
  try {
    hints.arrowTypeCycled("sharp");
    expect(hints.snapshot()?.fadeDurationMs).toBe(CURSOR_HINT_FADE_DURATION);
    expect(jest.getTimerCount()).toBe(2);
    jest.advanceTimersByTime(CURSOR_HINT_DURATION - 1);
    expect(hints.snapshot()?.fading).toBe(false);
    hints.arrowTypeCycled("elbow");
    expect(jest.getTimerCount()).toBe(2);
    jest.advanceTimersByTime(CURSOR_HINT_FADE_DURATION + 1);
    expect(hints.snapshot()?.fading).toBe(false);
    jest.advanceTimersByTime(CURSOR_HINT_DURATION - CURSOR_HINT_FADE_DURATION - 1);
    expect(hints.snapshot()?.fading).toBe(true);
    jest.advanceTimersByTime(CURSOR_HINT_FADE_DURATION);
    expect(hints.snapshot()).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(seen.map(hint => hint?.fading ?? null)).toEqual([false, false, true, null]);

    hints.arrowTypeCycled("round");
    hints.pointerDown();
    expect(hints.snapshot()).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    hints.arrowTypeCycled("sharp");
    hints.dispose();
    const notifications = seen.length;
    hints.pointerMove({ x: 200, y: 250 });
    hints.toolShortcut("arrow", "digit", "round");
    hints.arrowTypeCycled("elbow");
    hints.pointerDown();
    hints.dispose();
    jest.advanceTimersByTime(10_000);
    expect(hints.snapshot()).toBeNull();
    expect(seen).toHaveLength(notifications);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    hints.dispose();
    jest.useRealTimers();
  }
});

test("source placement uses measured client coordinates, flips and clamps, without assuming an island size", async () => {
  let changes = 0;
  const hints = await NativeCursorHints.create(() => changes++);
  try {
    hints.pointerMove({ x: 150, y: 100 });
    hints.arrowTypeCycled("round");
    expect(hints.snapshot()?.position).toBeNull();
    const cases = [
      { cursor: { x: 150, y: 100 }, container: { left: 100, top: 50, width: 900, height: 600 }, element: { width: 28, height: 28 } },
      { cursor: { x: 990, y: 640 }, container: { left: 100, top: 50, width: 900, height: 600 }, element: { width: 28, height: 28 } },
      { cursor: { x: 10, y: 20 }, container: { left: 100, top: 50, width: 18, height: 20 }, element: { width: 40, height: 34 } },
      { cursor: { x: 300, y: 200 }, container: { left: -100, top: -50, width: 600, height: 400 }, element: { width: 32, height: 20 } },
    ];
    for (const input of cases) {
      hints.setViewport(input.container, input.element);
      hints.pointerMove(input.cursor);
      expect(hints.snapshot()?.position).toEqual(positionElementBesideCursor({ ...input, gap: CURSOR_HINT_GAP }));
    }
    const before = changes;
    const last = cases.at(-1)!;
    hints.setViewport(last.container, last.element);
    hints.pointerMove(last.cursor);
    expect(changes).toBe(before);
    const snapshot = hints.snapshot()!;
    snapshot.position!.left = -999;
    expect(hints.snapshot()?.position?.left).not.toBe(-999);
  } finally { hints.dispose(); }
});

test("documents do not share transient hint atoms, cooldowns or dismissal", async () => {
  const first = await NativeCursorHints.create(() => {});
  const second = await NativeCursorHints.create(() => {});
  try {
    first.pointerMove({ x: 20, y: 30 });
    second.pointerMove({ x: 80, y: 100 });
    first.toolShortcut("arrow", "letter", "sharp");
    expect(first.snapshot()).not.toBeNull();
    expect(second.snapshot()).toBeNull();
    second.toolShortcut("line", "letter", "round");
    expect(second.snapshot()).not.toBeNull();
    first.pointerDown();
    expect(first.snapshot()).toBeNull();
    expect(second.snapshot()).not.toBeNull();
  } finally { first.dispose(); second.dispose(); }
});
