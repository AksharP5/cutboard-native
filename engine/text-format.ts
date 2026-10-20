import { z } from "zod";
import { elementFieldsSchema, EngineError, type Params } from "./protocol";
import { isNonDeletedElement, type AppState, type ExcalidrawTextElement } from "./upstream";

const fields = elementFieldsSchema.shape;
const fontFamily = fields.fontFamily.unwrap();
const textFormattingSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("autoResize"), data: z.undefined() }),
  z.object({ name: z.literal("changeStrokeColor"), data: z.object({ color: fields.strokeColor.unwrap() }).strict() }),
  z.object({ name: z.literal("changeBackgroundColor"), data: z.object({ color: fields.backgroundColor.unwrap() }).strict() }),
  z.object({ name: z.literal("changeOpacity"), data: fields.opacity.unwrap() }),
  z.object({ name: z.literal("changeFontFamily"), data: z.object({ currentItemFontFamily: fontFamily, currentHoveredFontFamily: fontFamily.nullable().optional() }).strict() }),
  z.object({ name: z.literal("changeFontSize"), data: fields.fontSize.unwrap() }),
  z.object({ name: z.literal("increaseFontSize"), data: z.undefined() }),
  z.object({ name: z.literal("decreaseFontSize"), data: z.undefined() }),
  z.object({ name: z.literal("changeTextAlign"), data: fields.textAlign.unwrap() }),
  z.object({ name: z.literal("changeVerticalAlign"), data: fields.verticalAlign.unwrap() }),
]);
export type TextFormattingAction = z.infer<typeof textFormattingSchema>;
const actionNames: ReadonlySet<string> = new Set(textFormattingSchema.options.map(option => option.shape.name.value));
const styleSchema = elementFieldsSchema.pick({ strokeColor: true, backgroundColor: true, opacity: true, fontFamily: true, fontSize: true, textAlign: true, verticalAlign: true }).extend({ fontFamily: fontFamily.optional() }).strict();

export function isTextFormattingAction(name: string): name is TextFormattingAction["name"] {
  return actionNames.has(name);
}

/** Source property actions accept wider app-state patches; a text lease does not. */
export function parseTextFormattingAction(name: string, data: unknown): TextFormattingAction {
  const parsed = textFormattingSchema.safeParse({ name, data });
  if (!parsed.success) throw new EngineError("INVALID_PARAMS", `Invalid text formatting action: ${parsed.error.message}`);
  return parsed.data;
}

export function textStyleActions(params: Params<"set_style">, text: Pick<ExcalidrawTextElement, "id" | "containerId">): TextFormattingAction[] {
  const targets = new Set([text.id, ...(text.containerId ? [text.containerId] : [])]);
  if (params.ids && (!params.ids.length || params.ids.some(id => !targets.has(id)))) {
    throw new EngineError("BUSY", "Style changes during text editing must target the active text or its container.");
  }
  const parsed = styleSchema.safeParse(params.style);
  if (!parsed.success) throw new EngineError("INVALID_PARAMS", `Only text formatting properties can change during text editing: ${parsed.error.message}`);
  const style = parsed.data, actions: TextFormattingAction[] = [];
  if (style.fontFamily !== undefined) actions.push({ name: "changeFontFamily", data: { currentItemFontFamily: style.fontFamily, currentHoveredFontFamily: null } });
  if (style.fontSize !== undefined) actions.push({ name: "changeFontSize", data: style.fontSize });
  if (style.textAlign !== undefined) actions.push({ name: "changeTextAlign", data: style.textAlign });
  if (style.verticalAlign !== undefined) actions.push({ name: "changeVerticalAlign", data: style.verticalAlign });
  if (style.strokeColor !== undefined) actions.push({ name: "changeStrokeColor", data: { color: style.strokeColor } });
  if (style.backgroundColor !== undefined) actions.push({ name: "changeBackgroundColor", data: { color: style.backgroundColor } });
  if (style.opacity !== undefined) actions.push({ name: "changeOpacity", data: style.opacity });
  return actions;
}

/** WYSIWYG clears ordinary selection; formatting targets only its active text. */
export function textFormattingState(state: AppState, text: ExcalidrawTextElement): AppState {
  if (!isNonDeletedElement(text)) throw new EngineError("NOT_FOUND", "The text being formatted was deleted.");
  return { ...state, selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: null, editingTextElement: text };
}
