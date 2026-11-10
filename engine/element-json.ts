import type { ExcalidrawElement } from "@excalidraw/element/types";

const serialized = new WeakMap<ExcalidrawElement, { version: number; versionNonce: number; json: string; fingerprint: string }>();

/** JSON for one element, reused while the same object keeps its version and nonce.
 * Source mutators bump both, as the saved-content hash in history.ts already relies on. */
function serialize(element: ExcalidrawElement) {
  const cached = serialized.get(element);
  if (cached?.version === element.version && cached.versionNonce === element.versionNonce) return cached;
  const json = JSON.stringify(element);
  // Editing copies can share versions while painting differently; hash their content.
  const value = { version: element.version, versionNonce: element.versionNonce, json, fingerprint: Bun.hash(json).toString(16) };
  serialized.set(element, value);
  return value;
}

export function elementJson(element: ExcalidrawElement | null | undefined) {
  return element ? serialize(element).json : "null";
}

export function elementFingerprint(element: ExcalidrawElement | null | undefined) {
  return element ? serialize(element).fingerprint : "null";
}
