// Generated from pinned components/CursorHint.tsx by scripts/cursor-hint-lifecycle.ts.
// Source SHA-256: 2c0116a6df55aaedce3ea8bf3ce04097bf30538f7722224dd6e800c11e5205af
import { EVENT } from "@excalidraw/common";

export const CURSOR_HINT_DURATION = 700;
export const CURSOR_HINT_FADE_DURATION = 100;
export const CURSOR_HINT_GAP = 16;

export type CursorHintLifecycleHost<Timer> = {
  window: {
    setTimeout(callback: () => void, delay: number): Timer;
    clearTimeout(timer: Timer): void;
    addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
    removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;
  };
  nonce: number | undefined;
  setIsFadingOut(fading: boolean): void;
  setHint(hint: null): void;
};

export function startCursorHintLifecycle<Timer>({ window, nonce, setIsFadingOut, setHint }: CursorHintLifecycleHost<Timer>) {
  const effect = () => {
    if (nonce == null) {
      return;
    }

    setIsFadingOut(false);

    const fadeTimer = window.setTimeout(() => {
      setIsFadingOut(true);
    }, CURSOR_HINT_DURATION);
    const hideTimer = window.setTimeout(() => {
      setHint(null);
    }, CURSOR_HINT_DURATION + CURSOR_HINT_FADE_DURATION);

    // hide immediately when the user starts interacting (e.g. drawing)
    // so the hint doesn't get in the way
    const onPointerDown = () => {
      setHint(null);
    };
    window.addEventListener(EVENT.POINTER_DOWN, onPointerDown, {
      capture: true,
    });

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(hideTimer);
      window.removeEventListener(EVENT.POINTER_DOWN, onPointerDown, {
        capture: true,
      });
    };
  };
  return effect();
}
