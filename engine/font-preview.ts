import { performFontPreview } from "./actions";
import { EngineError, assertElementMetadata, type Params } from "./protocol";
import { textFormattingState } from "./text-format";
import type { AppState, BinaryFiles, ExcalidrawElement } from "./upstream";

/** Source layout runs on a fresh scene; no cached whole objects are ever restored. */
export async function createFontPreview(elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles, fontFamily: NonNullable<Params<"preview_font">["fontFamily"]>) {
  const input = structuredClone({ elements: [...elements], appState });
  const editing = input.appState.editingTextElement;
  if (editing) input.appState = textFormattingState(input.appState, editing);
  const result = await performFontPreview(fontFamily, { ...input, files });
  if (!result.applied) throw new EngineError("FONT_PREVIEW_FAILED", "The source could not preview this font.");
  assertElementMetadata(result.elements);
  return { elements: result.elements, fontFamily, skipped: !result.hasElementResult };
}
