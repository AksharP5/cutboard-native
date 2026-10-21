import { performAction } from "./actions";
import { assertElementMetadata, EngineError } from "./protocol";
import { textFormattingState } from "./text-format";
import type { AppState, BinaryFiles, ExcalidrawElement } from "./upstream";

/** Run source targeting and normalization without installing its durable result. */
export async function createOpacityPreview(elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles, opacity: number) {
  const input = structuredClone({ elements: [...elements], appState });
  if (input.appState.editingTextElement) input.appState = textFormattingState(input.appState, input.appState.editingTextElement);
  const result = await performAction("changeOpacity", opacity, { ...input, files });
  if (!result.applied) throw new EngineError("OPACITY_PREVIEW_FAILED", "The source could not preview this opacity.");
  assertElementMetadata(result.elements);
  return result.elements;
}
