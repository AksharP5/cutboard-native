import type { ExcalidrawElement } from "@excalidraw/element/types";

const serialized = new WeakMap<ExcalidrawElement, { version: number; versionNonce: number; json: string }>();

/** JSON for one element, reused while the same object keeps its version and nonce.
 * Source mutators bump both, as the saved-content hash in history.ts already relies on. */
export function elementJson(element: ExcalidrawElement | null | undefined) {
  if (!element) return "null";
  const cached = serialized.get(element);
  if (cached?.version === element.version && cached.versionNonce === element.versionNonce) return cached.json;
  const json = JSON.stringify(element);
  serialized.set(element, { version: element.version, versionNonce: element.versionNonce, json });
  return json;
}
