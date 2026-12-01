import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { FONT_FAMILY, FONT_METADATA, IMAGE_MIME_TYPES } from "@excalidraw/common";
import { assetImportSchema } from "./assets";
import { assetSearchSchema } from "./asset-search";
import { chartTypeSchema } from "./charts";
import { sideUiSchema } from "./viewport";

const object = z.record(z.string(), z.unknown());
const number = z.number().finite();
export const fontFamilySchema = z.enum(FONT_FAMILY);
export const persistedFontFamilySchema = z.union([number.int().positive(), z.string()]);
const pickerFontFamilySchema = z.enum(Object.fromEntries(Object.entries(FONT_FAMILY)
  .filter(([, family]) => !FONT_METADATA[family]?.private && !FONT_METADATA[family]?.fallback)));
const browserModifiers = { shift: z.boolean().optional(), ctrl: z.boolean().optional(), alt: z.boolean().optional(), meta: z.boolean().optional() };
const imeText = z.string().refine(text => text.isWellFormed(), "IME text must contain valid Unicode");
const generationHtml = z.string().refine(html => html.isWellFormed(), "HTML must contain valid Unicode");
const generationResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), html: generationHtml }).strict(),
  z.object({ status: z.literal("error"), message: z.string().min(1) }).strict(),
]);
export const browserInputSchemas = {
  pointer: z.object({ phase: z.enum(["down", "move", "up"]), x: number, y: number,
    button: z.union([z.enum(["left", "middle", "right"]), z.literal(1), z.literal(2), z.literal(3)]).optional(),
    clickCount: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), ...browserModifiers }).strict(),
  key: z.object({ phase: z.enum(["down", "up"]), key: z.string().min(1), text: z.string().optional(), ...browserModifiers }).strict()
    .refine(input => !(input.key === "Unidentified" && input.text !== undefined && (input.ctrl || input.alt || input.meta)),
      "A text commit cannot have ctrl, alt or meta modifiers"),
  scroll: z.object({ x: number, y: number, deltaX: number.optional(), deltaY: number.optional(), ...browserModifiers }).strict(),
  ime: z.discriminatedUnion("action", [
    z.object({ action: z.literal("preedit"), text: imeText, cursor: number.int().nonnegative() }).strict()
      .refine(input => input.cursor <= input.text.length && input.text.slice(0, input.cursor).isWellFormed(),
        "The cursor must be a valid UTF16 text boundary"),
    z.object({ action: z.literal("commit"), text: imeText }).strict(),
    z.object({ action: z.literal("cancel") }).strict(),
    z.object({ action: z.literal("unmark") }).strict(),
    z.object({ action: z.literal("delete"), offset: number.int(), count: number.int().nonnegative() }).strict(),
  ]),
  inspect: z.object({}).strict(),
  screenshot: z.object({}).strict(),
  fullscreen: z.object({ enabled: z.boolean() }).strict(),
  restart: z.object({}).strict(),
} as const;
export const browserOperationSchema = z.object(browserInputSchemas).keyof();
const browserInput = z.union(Object.values(browserInputSchemas));
export const browserRequestSchema = z.object({ id: z.string().min(1).optional(), popupId: z.uuid().optional(),
  operation: browserOperationSchema, input: browserInput.optional() }).strict()
  .superRefine((request, context) => {
    if ((request.id !== undefined) === (request.popupId !== undefined)) context.addIssue({ code: "custom", message: "Provide exactly one of id or popupId" });
    if (request.popupId !== undefined && (request.operation === "fullscreen" || request.operation === "restart")) {
      context.addIssue({ code: "custom", path: ["operation"], message: "Popup targets do not support fullscreen or restart" });
    }
    const input = browserInputSchemas[request.operation].safeParse(request.input ?? {});
    if (!input.success) for (const issue of input.error.issues) context.addIssue({ code: "custom", path: ["input", ...issue.path], message: issue.message });
  });
const downloadId = z.string().min(1);
export const browserDownloadInputSchemas = {
  list: z.object({}).strict(),
  save: z.object({ downloadId, path: z.string().min(1).refine(path => path.isWellFormed() && !path.includes("\0") && isAbsolute(path), "Download destinations must be absolute paths without null characters") }).strict(),
  cancel: z.object({ downloadId }).strict(),
} as const;
export const browserAudioInputSchema = z.object({ muted: z.boolean().optional() }).strict();
const browserDownloadAction = z.object(browserDownloadInputSchemas).keyof();
export const browserDialogInputSchemas = {
  list: z.object({}).strict(),
  respond: z.object({ dialogId: z.uuid(), accept: z.boolean(),
    text: z.string().refine(text => text.isWellFormed() && !text.includes("\0") && Buffer.byteLength(text, "utf8") <= 65_536,
      "Dialog text must be valid Unicode without null characters and at most 65536 UTF-8 bytes").optional() }).strict(),
} as const;
const browserDialogAction = z.object(browserDialogInputSchemas).keyof();
export const browserPopupInputSchemas = {
  list: z.object({}).strict(),
  select: z.object({ popupId: z.uuid().nullable() }).strict(),
  close: z.object({ popupId: z.uuid() }).strict(),
} as const;
const browserPopupAction = z.object(browserPopupInputSchemas).keyof();
export const browserFileChooserInputSchemas = {
  list: z.object({}).strict(),
  select: z.object({ chooserId: z.uuid(), paths: z.array(z.string().min(1).refine(path => path.isWellFormed() && !path.includes("\0") && isAbsolute(path),
    "Chosen files must be absolute paths without null characters")).min(1).max(1000) }).strict(),
  cancel: z.object({ chooserId: z.uuid() }).strict(),
} as const;
const browserFileChooserAction = z.object(browserFileChooserInputSchemas).keyof();
export const browserOptionMenuInputSchemas = {
  list: z.object({}).strict(),
  select: z.object({ menuId: z.uuid(), index: number.int().nonnegative() }).strict(),
  cancel: z.object({ menuId: z.uuid() }).strict(),
} as const;
const browserOptionMenuAction = z.object(browserOptionMenuInputSchemas).keyof();
const colorChannel = number.min(0).max(1);
const browserRgba = z.tuple([colorChannel, colorChannel, colorChannel, colorChannel]);
export const browserColorChooserInputSchemas = {
  list: z.object({}).strict(),
  set: z.object({ chooserId: z.uuid(), rgba: browserRgba }).strict(),
  finish: z.object({ chooserId: z.uuid(), rgba: browserRgba.optional() }).strict(),
  cancel: z.object({ chooserId: z.uuid() }).strict(),
} as const;
const browserColorChooserAction = z.object(browserColorChooserInputSchemas).keyof();
const ids = z.array(z.string().min(1)).max(100_000);
// A grouped base64 pattern stops matching valid input near 8 MB in JavaScriptCore; this one scans linearly.
const base64Image = z.string().min(4).max(44_739_244).regex(/^[A-Za-z0-9+/]*={0,2}$/, "Expected base64 image data").refine(data => data.length % 4 === 0, "Expected base64 image data");
const revision = { expectedRevision: z.number().int().nonnegative().optional() };
const command = <T extends z.ZodRawShape>(shape: T) => z.object({ ...shape, ...revision });
const empty = command({});
const projectPath = z.string().min(1).refine(path => !path.includes("\0") && path.isWellFormed(), "Path must contain valid Unicode without NUL");
const pointerInput = command({ phase: z.enum(["down", "move", "up", "cancel"]), x: number, y: number,
  pointerType: z.enum(["mouse", "pen", "touch"]).optional(), pointerId: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  coordinateSpace: z.enum(["scene", "viewport"]).optional(),
  button: z.number().int().optional(), pressure: number.min(0).max(1).optional(), shift: z.boolean().optional(), alt: z.boolean().optional(), ctrl: z.boolean().optional(), clickCount: z.number().int().optional(), timeStamp: number.nonnegative().optional() });
const completeTouchIdentity = (sample: { pointerType?: string; pointerId?: number }) => sample.pointerType !== "touch" || sample.pointerId !== undefined;
const touchIdentityMessage = "Touch samples require a fresh safe pointerId and matching contact identity";
const pointerMoves = command({ moves: z.array(pointerInput.omit({ phase: true, expectedRevision: true }).strict().refine(completeTouchIdentity, touchIdentityMessage)).min(1).max(64) }).strict();
const keyInput = command({ phase: z.enum(["down", "up"]).default("down"), key: z.string(), text: z.string().optional(), ctrl: z.boolean().optional(), shift: z.boolean().optional(), alt: z.boolean().optional() });
const scrollInput = command({ deltaX: number.default(0), deltaY: number.default(0), zoom: number.min(0.05).max(30).optional() });
const canvasEvent = z.discriminatedUnion("type", [
  pointerInput.omit({ expectedRevision: true }).extend({ type: z.literal("pointer") }).strict().refine(completeTouchIdentity, touchIdentityMessage),
  pointerMoves.omit({ expectedRevision: true }).extend({ type: z.literal("pointer_moves") }).strict(),
  keyInput.omit({ expectedRevision: true }).extend({ type: z.literal("key") }).strict(),
  scrollInput.omit({ expectedRevision: true }).extend({ type: z.literal("scroll") }).strict(),
]);
const selection = command({ ids: ids.optional() });
const chartDialogId = z.string().min(1).optional();
const chartChoice = command({ type: chartTypeSchema.or(z.literal("plaintext")), colorSeed: number.optional(), dialogId: chartDialogId });
export const tools = ["selection", "lasso", "rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image", "eraser", "hand", "frame", "magicframe", "stickynote", "embeddable", "laser", "autoshape", "bucketfill"] as const;
export const commandSchemas = {
  commands: empty,
  get_actions: empty,
  get_context_menu: command({ x: number, y: number }),
  select_link_target: command({ ids }),
  set_link_url: command({ link: z.string().max(100_000).nullable() }),
  confirm_element_link: empty,
  cancel_element_link: empty,
  run_action: command({ name: z.string(), data: z.unknown().optional(), expectedSelection: ids.optional() }),
  get_tools: empty,
  get_embeds: empty,
  get_generations: empty,
  select_magicframe_tool: empty,
  generation_begin: command({ frameId: z.string().min(1) }),
  generation_partial: command({ jobId: z.string().min(1), html: generationHtml }),
  generation_finish: command({ jobId: z.string().min(1), result: generationResult }),
  generation_cancel: command({ jobId: z.string().min(1) }),
  generation_claim: command({ jobId: z.string().min(1) }),
  set_active_embed: command({ id: z.string().min(1).nullable(), activationToken: z.string().min(1).optional() }),
  "ui.embed_fullscreen": command({ id: z.string().min(1) }),
  embed_browser: browserRequestSchema.safeExtend(revision),
  browser_download: command({ action: browserDownloadAction, downloadId: downloadId.optional(), path: browserDownloadInputSchemas.save.shape.path.optional() }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserDownloadInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  browser_audio: browserAudioInputSchema.extend(revision),
  browser_dialog: command({ action: browserDialogAction, dialogId: browserDialogInputSchemas.respond.shape.dialogId.optional(),
    accept: browserDialogInputSchemas.respond.shape.accept.optional(), text: browserDialogInputSchemas.respond.shape.text }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserDialogInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  browser_popup: command({ action: browserPopupAction, popupId: browserPopupInputSchemas.select.shape.popupId.optional() }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserPopupInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  browser_file_chooser: command({ action: browserFileChooserAction, chooserId: browserFileChooserInputSchemas.select.shape.chooserId.optional(),
    paths: browserFileChooserInputSchemas.select.shape.paths.optional() }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserFileChooserInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  browser_option_menu: command({ action: browserOptionMenuAction, menuId: browserOptionMenuInputSchemas.select.shape.menuId.optional(),
    index: browserOptionMenuInputSchemas.select.shape.index.optional() }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserOptionMenuInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  browser_color_chooser: command({ action: browserColorChooserAction, chooserId: browserColorChooserInputSchemas.set.shape.chooserId.optional(),
    rgba: browserRgba.optional() }).strict()
    .superRefine(({ action, expectedRevision: _revision, ...input }, context) => {
      const result = browserColorChooserInputSchemas[action].safeParse(input);
      if (!result.success) for (const issue of result.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }),
  get_locales: empty,
  set_language: command({ code: z.string().min(1).max(64) }),
  inspect_file: command({ path: z.string().min(1) }),
  project_list: command({ path: projectPath }).strict(),
  project_create: command({ path: projectPath }).strict(),
  page_create: command({ path: projectPath }).strict(),
  follow_link: command({ id: z.string().min(1) }),
  get_color_palette: command({ color: z.string().optional() }),
  sample_color: command({ x: number, y: number }),
  asset_search: assetSearchSchema.extend(revision),
  asset_import: assetImportSchema,
  asset_list: empty,
  asset_place: command({ id: z.string().regex(/^[a-f\d]{32}$/), x: number.default(0), y: number.default(0), width: number.positive().optional() }),
  asset_cancel: command({ jobId: z.string().min(1).max(100) }),
  get_stats: command({ ids: ids.optional() }),
  search: command({ query: z.string(), caseSensitive: z.boolean().default(false) }),
  set_interface: command({ fullscreen: z.boolean().optional(), commandPaletteOpen: z.boolean().optional(), zenMode: z.boolean().optional(), viewMode: z.boolean().optional(), statsOpen: z.boolean().optional(), searchOpen: z.boolean().optional(), shortcutsOpen: z.boolean().optional(), hyperlinkOpen: z.boolean().optional(), shapeSwitchOpen: z.boolean().optional(), inspectorOpen: z.boolean().optional() }),
  bucket_fill: command({ x: number, y: number, style: object.optional() }),
  crop_image: command({ id: z.string(), handle: z.enum(["n", "s", "e", "w", "nw", "ne", "se", "sw"]), x: number, y: number, naturalWidth: number.positive(), naturalHeight: number.positive(), maintainAspectRatio: z.boolean().optional(), fromCenter: z.boolean().optional() }),
  uncrop_image: command({ id: z.string() }),
  uncrop_images: command({ ids }),
  ping: empty,
  get_state: command({ sinceRevision: z.number().int().optional() }),
  get_scene: command({ ids: ids.optional(), includeDeleted: z.boolean().optional(), type: z.string().optional() }),
  get_selection: empty,
  subscribe: command({ incremental: z.boolean().optional(), browserHost: z.boolean().optional(), embedPatches: z.boolean().optional() }),
  create_elements: command({ elements: z.array(object).min(1).max(10_000) }),
  update_elements: command({ updates: z.array(z.object({ id: z.string(), fields: object })).min(1).max(10_000) }),
  set_position: command({ ids: ids.optional(), property: z.enum(["x", "y"]), value: number }),
  set_dimension: command({ ids: ids.optional(), property: z.enum(["width", "height"]), value: number }),
  delete_elements: selection,
  connect: command({ fromId: z.string(), toId: z.string(), label: z.string().optional(), elbowed: z.boolean().optional(), style: object.optional() }),
  add_image: command({ path: z.string().min(1), x: number.default(0), y: number.default(0), width: number.positive().optional(), positioning: z.enum(["top-left", "cursor"]).default("top-left") }).refine(p => p.positioning !== "cursor" || p.width === undefined, "Cursor insertion uses upstream natural image sizing; omit width."),
  add_images: command({ paths: z.array(z.string().min(1)).min(1).max(1000), x: number.default(0), y: number.default(0) }),
  paste_image: command({ data: base64Image, mimeType: z.enum(IMAGE_MIME_TYPES), x: number.default(0), y: number.default(0), width: number.positive().optional(), positioning: z.enum(["top-left", "cursor"]).default("top-left") }).refine(p => p.positioning !== "cursor" || p.width === undefined, "Cursor insertion uses upstream natural image sizing; omit width."),
  import_mermaid: command({ definition: z.string().min(1).max(1_000_000), x: number.default(0), y: number.default(0), fontSize: number.positive().max(10000).default(20) }),
  begin_text_edit: command({ id: z.string().optional(), hitTest: z.boolean().default(false), x: number.default(0), y: number.default(0), style: object.optional() }),
  preview_font: command({ fontFamily: fontFamilySchema.nullable() }),
  preview_opacity: command({ previewId: z.string().min(1).max(200), opacity: number.min(0).max(100).nullable(), expectedSelection: ids.optional() }).strict()
    .refine(input => input.opacity === null || input.expectedRevision !== undefined, { path: ["expectedRevision"], message: "Numeric opacity previews require expectedRevision" }),
  get_font_picker: command({ query: z.string().optional() }).strict(),
  set_font_top_picks: command({ fontFamilies: z.array(pickerFontFamilySchema) }).strict(),
  update_text: command({ sessionId: z.string(), text: z.string() }),
  finish_text_edit: command({ sessionId: z.string(), cancel: z.boolean().optional(), takeover: z.boolean().optional() }),
  add_text: command({ text: z.string(), x: number.optional(), y: number.optional(), containerId: z.string().optional(), style: object.optional() }),
  copy: selection,
  cut: selection,
  paste: command({ text: z.string(), x: number.default(0), y: number.default(0), plain: z.boolean().default(false) }),
  chart_preview: chartChoice,
  chart_insert: chartChoice,
  chart_close: command({ dialogId: chartDialogId }),
  duplicate: command({ ids: ids.optional(), dx: number.default(20), dy: number.default(20) }),
  add_points: command({ id: z.string(), points: z.array(z.tuple([number, number])).min(1).max(100_000), coordinates: z.enum(["world", "local"]).default("world") }),
  delete_points: command({ id: z.string(), indices: z.array(z.number().int().nonnegative()).min(1).max(100_000) }),
  cancel_gesture: empty,
  finalize: empty,
  select: command({ ids }),
  group: selection,
  ungroup: selection,
  align: command({ ids: ids.optional(), axis: z.enum(["x", "y"]), position: z.enum(["start", "center", "end"]) }),
  distribute: command({ ids: ids.optional(), axis: z.enum(["x", "y"]) }),
  reorder: command({ ids: ids.optional(), position: z.enum(["front", "back", "forward", "backward"]) }),
  lock: selection,
  unlock: selection,
  undo: empty,
  redo: empty,
  batch: command({ commands: z.array(z.object({ method: z.string(), params: object.optional() })).min(1).max(1000) }),
  set_tool: command({ tool: z.enum(tools), locked: z.boolean().optional() }),
  canvas_input: command({ event: canvasEvent }).strict(),
  set_tool_lock: command({ locked: z.boolean() }),
  set_style: command({ style: object, ids: ids.optional() }),
  set_viewport: command({ width: number.positive().optional(), height: number.positive().optional(), scale: number.positive().max(16).optional(), zoom: number.min(0.05).max(30).optional(), scrollX: number.optional(), scrollY: number.optional(), theme: z.enum(["light", "dark"]).optional(), gridSize: number.positive().nullable().optional(), sideUi: sideUiSchema.optional() }),
  import_file: command({ path: z.string().min(1) }),
  save: command({ path: z.string().min(1).optional(), force: z.boolean().optional() }),
  discard_changes: empty,
  export_file: command({ format: z.enum(["excalidraw", "svg", "png"]), path: z.string().optional(), ids: ids.optional() }),
  library_get: empty,
  library_add: command({ ids: ids.optional(), name: z.string().optional() }),
  library_remove: command({ id: z.string().min(1).optional(), ids: ids.min(1).optional() }).refine(value => Number(!!value.id) + Number(!!value.ids?.length) === 1, "Provide exactly one of id or ids"),
  library_insert: command({ id: z.string().min(1).optional(), ids: ids.min(1).optional(), x: number.default(0), y: number.default(0) }).refine(value => Number(!!value.id) + Number(!!value.ids?.length) === 1, "Provide exactly one of id or ids"),
  library_import: command({ path: z.string() }),
  library_export: command({ path: z.string() }),
  "ui.pointer": pointerInput.refine(completeTouchIdentity, touchIdentityMessage),
  "ui.pointer_moves": pointerMoves,
  "ui.cursor_hint": z.discriminatedUnion("phase", [
    command({ phase: z.literal("move"), x: number, y: number }).strict(),
    command({ phase: z.literal("down") }).strict(),
  ]),
  "ui.browser_result": command({ requestId: z.string().min(1), hostToken: z.string().min(1), result: z.unknown().optional(), error: z.object({ code: z.string(), message: z.string() }).optional() }),
  "ui.key": keyInput,
  "ui.scroll": scrollInput,
  "ui.animate": empty,
} as const;
export type Method = keyof typeof commandSchemas;
export type Params<M extends Method> = z.infer<(typeof commandSchemas)[M]>;
export const requestSchema = z.object({ id: z.union([z.string(), z.number().finite()]), method: z.string(), params: object.optional() });
export type Request = z.infer<typeof requestSchema>;
export type Response = { id: Request["id"]; result: unknown } | { id: Request["id"] | null; error: { code: string; message: string } };
export class EngineError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}
export function parseRequest(input: unknown): Request {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new EngineError("INVALID_REQUEST", parsed.error.message);
  return parsed.data;
}
export function parseParams<M extends Method>(method: M, input: unknown): Params<M> {
  const parsed = commandSchemas[method].safeParse(input ?? {});
  if (!parsed.success) throw new EngineError("INVALID_PARAMS", parsed.error.message);
  return parsed.data as Params<M>;
}
export function commandManifest() {
  return Object.entries(commandSchemas).filter(([name]) => !name.startsWith("ui.") && name !== "subscribe" && name !== "ping").map(([name, schema]) => ({
    name, description: descriptions[name] ?? name.replaceAll("_", " "), inputSchema: z.toJSONSchema(schema),
  }));
}
const descriptions: Record<string, string> = {
  canvas_input: "Send native canvas pointer, key or scroll input through the same source interaction path used by the human editor. Use event:{type:'pointer',phase:'down'|'move'|'up',x,y} with world coordinates, optional pressure/clickCount and shift/ctrl/alt modifiers; event:{type:'key',key,phase?,ctrl?,shift?,alt?}; or event:{type:'scroll',deltaX?,deltaY?,zoom?} with viewport-pixel deltas. Owned raw pen/touch contacts and an owned free draw stroke also accept event:{type:'pointer_moves',moves:[{x,y,pressure?,timeStamp?,shift?,ctrl?,alt?}]} with 1 to 64 ordered moves, retaining all samples with one presentation publication. Touch samples require a fresh JS-safe pointerId on down and the matching pointerType/pointerId on every sample. Native raw contacts use coordinateSpace:viewport and canvas-local coordinates. Chunks may contain different captured contact IDs in order. Raw pointer results include the authoritative viewport. Keep one CLI rpc or MCP connection open for the entire gesture or text edit: other connections cannot continue its pointer/text ownership, and disconnect finalizes its latest valid gesture. Key Ctrl+Z/Y follows human pending-gesture gates; the semantic undo/redo commands finalize pending work before traversing shared history. Select a tool first with set_tool. Saved content changes only through the existing interaction/history rules.",
  asset_search: "Find existing public logos or images using query and explicit context. Logo searches use curated indexes by default; research:true uses the installed authenticated Codex CLI, including for photographs. Returns candidates and warnings without placing anything. Inspect preview and entity evidence before importing. Supply jobId to allow cancellation from another request to this engine. Only the supplied query/context are sent for research, never the drawing.",
  asset_import: "Save a reusable asset and place it in this drawing as one undoable edit. Provide exactly one local path or remote assetUrl. Local files need title. Remote results require title, entity, sourcePageUrl and rationale; retain sourceKind, license, licenseUrl and svgColor when supplied. Forward kind and query from the search request: kind:'logo' trims transparent raster margins, while the default is 'image'. Search context remains request-only. Returns asset metadata and placed element ids.",
  asset_list: "List the local reusable asset catalog shared across drawings, including stable ids, decoded PNG previews, provenance and catalogRevision. Reading this catalog does not change drawing content or undo history. Use asset_place to insert a saved id.",
  asset_place: "Place a saved asset id at x/y with optional width, using its locally stored image bytes and provenance. No source download is required. This is one drawing undo step; undoing placement leaves the reusable catalog entry intact.",
  asset_cancel: "Cancel an active asset_search by its caller-supplied jobId. Send this from another CLI/MCP request to the same drawing engine while the search is pending. Returns cancelled:false when no matching search is running. Cancellation does not change the drawing or remove saved assets.",
  get_locales: "Read upstream languages and the active translation catalog. Language preferences are separate from drawings.",
  set_language: "Change the app language using an upstream language code. This does not change document content or history.",
  get_embeds: "Read ready embedded browser content, its current canvas layout, active id and any delayed activation token. Browser state is transient and is not saved or added to drawing history.",
  get_generations: "List pending diagram-to-code jobs with jobId, frameId, iframeId and whether this connection owns each job. Use generation_claim to explicitly take ownership of an existing job. Owner connection identities are not exposed.",
  select_magicframe_tool: "Select the upstream magic-frame workflow. An empty or frame-member selection enters drawing; an eligible selection wraps or reuses a magic frame and starts generation owned by this connection. Keep the connection open to stream, finish or explicitly transfer the returned job.",
  generation_begin: "Begin local diagram-to-code generation from a nonempty magic frame. The source algorithm creates a pending iframe and returns jobId, the iframe, frame and source children. No generation provider is invoked. Keep this RPC or MCP connection open, send cumulative HTML with generation_partial, then generation_finish or generation_cancel. Disconnect interrupts jobs unless another persistent connection has explicitly claimed them.",
  generation_partial: "Publish a cumulative HTML snapshot to a pending job owned by this persistent connection. Upstream recognizes HTML document prefixes; accepted snapshots must append to the previously accepted HTML. Partial output is transient and does not become saved terminal HTML. Keep the connection open until generation_finish or generation_cancel.",
  generation_finish: "Finish a pending job owned by this persistent connection with result:{status:'done',html} or result:{status:'error',message}. Actual upstream generation handling normalizes completed HTML and error display. Completion ends the job; stale or foreign completion cannot overwrite it. No external provider is invoked.",
  generation_cancel: "Interrupt a pending job owned by this persistent connection and persist its source interrupted state. Later partials or completion for this job are rejected. Disconnect has the same cancellation behavior unless another connection has claimed the job.",
  generation_claim: "Explicitly transfer a pending job to this persistent RPC or MCP connection. The former owner can no longer stream, finish or cancel it, and its disconnect cannot cancel the claimed job. Keep this connection open until generation_finish or generation_cancel.",
  set_active_embed: "Activate ready, approved, unlocked embedded content by id, or pass null to return keyboard input to the canvas. Omit activationToken for explicit immediate activation. Native hosts acknowledge a pending quick click with its token after readyAt; stale tokens are ignored. This does not change saved content or drawing history.",
  embed_browser: "Send a browser operation to exactly one target: id for a canonical canvas embed, or popupId for a live related child returned by browser_popup. Pointer, key, scroll and IME require the active interactive canvas embed with no popup presented, or the exact selected popup. Pointer and scroll x/y use CSS pixels relative to the target viewport. IME preedit cursors and delete offsets/counts use UTF16 units. Inspect and screenshot can read an explicit live popup without selecting it, or an inactive/pending unlocked canvas display. Canvas fullscreen uses input:{enabled:boolean} and requires an active interactive target. Canvas restart uses empty input and discards all ephemeral browser pages without replay. Popup targets do not support fullscreen or restart. Browser state, navigation and presentation may change while requests wait; stale input is rejected rather than retargeted or replayed. Requires an attached native browser host, returns its actual result and changes no drawing content or history.",
  browser_download: "List, save or cancel downloads held by the attached native browser. action:list accepts no downloadId or path and returns {downloads:[records]}; action:save requires downloadId and path and returns {download:record}; action:cancel requires downloadId without path and returns {download:record}. CLI/MCP paths are resolved relative to the caller; destinations must not already exist and are never overwritten. Downloads can outlive their iframe and need no selected or active embed. Native UI and agents share the same pending download; the first destination decision wins, and cancel can also stop an in-progress transfer. This changes neither the drawing nor its history. Disconnects and timeouts can have an unknown outcome; inspect the download list before deciding what to do next.",
  browser_audio: "Read or explicitly set audio muting for the document's attached native browser. Omit muted to query; pass muted:true to silence all its embedded pages or muted:false to allow sound. Returns {muted:boolean,playingAudio:boolean}; playingAudio can remain true while muted. Requires a ready native browser host, with no selected, active or surviving iframe required. Startup and browser restart are muted by default. Unmuting is transient, never saved in the drawing or replayed after disconnect/restart, and changes no drawing content or history. A timeout or disconnect can have an unknown outcome; query before deciding whether to send another change.",
  browser_dialog: "List or answer JavaScript dialogs held by the attached native browser, without requiring a selected, active or surviving iframe. action:list accepts no dialogId, accept or text and returns {dialogs:[{id,type,message,defaultText,popupId}]}; popupId identifies the owning related child, or null for the root page. type is alert, confirm, prompt or before_unload. action:respond requires dialogId and boolean accept and returns {responded:true,dialogId}. Alerts require accept:true without text. Confirm and before_unload forbid text; before_unload accept:true means Leave and false means Stay. An accepted prompt requires text, including an empty string; a cancelled prompt must omit text. Text must be valid Unicode without NUL and at most 65536 UTF-8 bytes. Native UI and agents share pending dialogs; the first valid response wins and resolved IDs expire. This changes neither drawing content nor history. Timeouts or disconnects can have an unknown outcome; list current dialogs before deciding what to send next, and never replay a response automatically.",
  browser_file_chooser: "List, select files for or cancel pending file requests from the attached native browser. action:list forbids chooserId and paths and returns {choosers:[{id,popupId,multiple,mimeTypes}],lastNotice}; popupId identifies the owning related child, or null for canvas content. lastNotice is the existing latest global browser notice and may belong to another operation or an inactive/closed page, not current chooser status. action:select requires chooserId UUID and 1..1000 paths; action:cancel requires chooserId without paths. CLI/MCP resolve nonempty paths relative to their working directory. Paths must be valid Unicode, absolute and without NUL; the browser validates existing regular files and single/multiple mode before consuming the request. MIME types are advisory. Only choose files intended for the requesting page. Selection returns {submitted:true,chooserId}, confirming submission to the native listener, not page acceptance or upload. Cancellation returns {cancelled:true,chooserId}. Native UI and agents share the same pending request; the first valid decision wins and stale IDs expire. No selected, active or surviving iframe is required, and drawing content, revision and history are unchanged. Timeouts/disconnects have an unknown outcome; list current requests before deciding what to do and never replay a selection automatically.",
  browser_option_menu: "List, select an item in or cancel pending web option menus from the attached native browser. action:list forbids menuId and index and returns {menus:[{id,popupId,items:[{index,label,tooltip,enabled,selected,groupLabel,groupChild}]}],lastNotice}; popupId is the owning related child UUID or null for canvas content, and tooltip is a string or null. Item indices and flags are the actual native values; do not infer separators or renumber items. Each menu has at most 4096 items and 256 KiB of labels/tooltips. lastNotice is the existing latest global browser notice and may belong to a different operation or inactive/closed page. action:select requires menuId UUID and a nonnegative integer index; disabled, group-label and out-of-range choices fail without consuming the menu. It returns {submitted:true,menuId,index}, confirming native listener activation, not the page's final value. action:cancel requires menuId without index and returns {cancelled:true,menuId}. Native UI and agents share the same menu; the first valid decision wins and stale IDs expire. No selected, active or surviving iframe is required, and drawing content, revision and history are unchanged. Timeouts/disconnects can have an unknown outcome; list current menus before deciding what to do and never replay a selection automatically.",
  browser_color_chooser: "List, preview, finish or cancel native color requests from the attached browser. action:list forbids chooserId and rgba and returns {choosers:[{id,popupId,rgba}],lastNotice}; popupId identifies the owning related child UUID or null for canvas content. rgba contains exactly four finite native red/green/blue/alpha channels in [0,1]. Use these native values without inferring DOM alpha or color-space attributes. lastNotice is the existing latest global browser notice and may belong to another operation or inactive/closed page. action:set requires chooserId UUID and rgba; it previews the color in the live page without consuming the request and returns {chooser:record}, a native RGBA snapshot that does not promise the request remains pending after acknowledgement. action:finish requires chooserId with optional final rgba, applied atomically before finishing, and returns {finished:true,chooserId}; omitting rgba preserves native precision. action:cancel requires chooserId without rgba, restores the initial native color, then returns {cancelled:true,chooserId}. Native UI and agents share requests; invalid input preserves them and the first valid terminal decision wins. No selected, active or surviving iframe is required; browser previews and rollback change no drawing content, revision, selection or history. Preview traffic uses ordinary capacity, leaving shared reserved slots for list/finish/cancel. Timeouts/disconnects can have unknown outcomes; list current requests before deciding what to send and never replay a preview or terminal decision automatically.",
  browser_popup: "List, present or request closure of real related browser pages opened by embedded content. action:list forbids popupId and returns {popups:[{id,sourcePopupId,title,uri,ready,navigationSerial}],selectedPopupId,lastNotice}. sourcePopupId identifies the originating retained page, or null for the canvas, independently of JavaScript window.opener and noopener. lastNotice is null or {popupId:UUID|null,code,message}, the latest bounded asynchronous popup notice. It may belong to an inactive or previously closed page; it is not current navigation status or proof of a recent operation's success/failure. It survives selection and page closure and resets on browser restart. action:select requires popupId UUID to present that child, or null to return to the canvas without closing it; returns {selectedPopupId}. action:close requires a UUID and returns {requested:true,popupId} immediately. Closure may require responding to a before_unload dialog with browser_dialog; Stay preserves the page. Use embed_browser with popupId for pointer/key/scroll/IME or explicit inspect/screenshot. Popup controls need an attached native browser but no surviving canvas embed. URLs are metadata, never instructions to reopen the page. Popups and presentation are transient, change no drawing content or history, and are discarded on browser restart. A timeout/disconnect can have an unknown outcome; list current pages before deciding what to send next and never replay a close or input automatically.",
  get_state: "Read the complete document, UI state, rendered layers, revision, and save status. Pass sinceRevision to avoid unchanged snapshots.",
  get_scene: "Read Excalidraw elements, files, and app state. Optional element ids or type filter.",
  create_elements: "Create upstream Excalidraw element skeletons. Supports labels and bound arrow endpoints. The entire call is one undo step.",
  update_elements: "Patch elements by stable id. Batches validate and commit atomically. Geometry updates recalculate bound elements.",
  set_position: "Set numeric inspector X or Y using upstream movement, rotated top-left coordinates, group bounds and active-image crop coordinates. Frame children and bound elements follow the source rules. Optional ids pins targets; omitted ids uses selection. One atomic undo step.",
  set_dimension: "Set numeric inspector width or height using upstream resizing, group scaling, text layout, frame membership and active-image crop rules. Single images preserve aspect ratio. Values round to two decimals before source constraints. Optional ids pins targets; omitted ids uses selection. One atomic undo step.",
  paste: "Paste Excalidraw clipboard data or text at world x/y. Text uses upstream multiline layout; supported provider URLs/embed snippets, safe SVG and valid Mermaid can become elements or images in one undo step. Spreadsheet data opens chart choices without changing the drawing; use chart_preview/chart_insert/chart_close. plain:true keeps text in one element, bypasses conversions, and retains structured clipboard seeds. Inspect returned warnings for conversion failures or provider link issues.",
  add_image: "Insert a local image. x/y specifies its top-left by default and optional width preserves aspect ratio. positioning:'cursor' uses upstream viewport/zoom sizing centered at x/y and assigns its source frame at the snapped placeholder; omit width in that mode. One undo step.",
  add_images: "Insert local images together using upstream normalization, cursor sizing and grid layout centered at x/y. Valid images commit in one undo step; warnings report unreadable or unsupported files. Existing images are not changed. Read ids and warnings before continuing.",
  uncrop_images: "Restore upstream uncropped geometry for explicit live image IDs in one atomic undo step. Every ID must identify an image. Duplicate IDs are applied once; returned ids follow scene order. An empty list changes nothing.",
  paste_image: "Insert base64 image bytes with a supported mimeType. Default x/y is top-left with optional width. positioning:'cursor' uses upstream cursor-centered viewport/zoom sizing; omit width in that mode. One undo step.",
  chart_preview: "Read an SVG preview of a pending pasted spreadsheet as an eligible bar, line or radar chart, or plaintext. Preview does not change drawing content or history. Optional colorSeed chooses source chart colors; reuse it on chart_insert to preserve the preview colors. Supply dialogId to reject stale dialog responses; omit it to use the current dialog.",
  chart_insert: "Insert a pending pasted spreadsheet as an eligible bar, line or radar chart, or plaintext, centered using upstream insertion behavior. This is one drawing undo step and closes the chart dialog. Use the preview's colorSeed to keep its colors. Supply dialogId to reject stale dialog responses; omit it to use the current dialog.",
  chart_close: "Close the pending spreadsheet chart dialog without inserting anything or changing drawing content or history. Supply dialogId to reject a stale close response; omit it to close the current dialog.",
  set_style: "Set default style and apply it to optional pinned target ids. Omitted ids uses the current selection; an empty ids array changes defaults only. Unknown or deleted targets reject the entire command.",
  batch: "Execute document commands atomically in one shared undo step. A failure rolls back the entire batch.",
  connect: "Connect two existing shapes with an upstream bound arrow and optional label.",
  library_add: "Save selected elements to the independent reusable library, including their images and bindings. This does not change document history or save status.",
  library_remove: "Remove library items by id or ids. Removing reusable items does not delete drawing elements.",
  library_insert: "Insert library id or ids at x/y. Multiple items use the upstream grid layout and commit as one shared undo step.",
  undo: "Undo the last shared document edit, including edits made by the human or another agent.",
  save: "Atomically save the current document. A different path writes a copy and keeps the running document identity and dirty state. Detects external changes unless force is explicitly true. Other live document owners and recovery journals are protected even with force.",
  export_file: "Export all elements or ids as Excalidraw JSON, PNG or SVG. Omitting path returns data without writing a file. File output respects live owners and cannot replace the current drawing. Editable exports require a new destination without recovery data; use Save with explicit force to replace a closed drawing. Repeated PNG/SVG image exports can replace the same image output.",
  project_list: "List immediate regular .excalidraw files in a local project folder, sorted by filename. Returns {path,pages:[{name,path}]} with canonical absolute paths and filename names including extensions. CLI/MCP resolve path relative to their working directory. No account or service is required; the current drawing, revision, lease and history are unchanged. Not allowed inside a scene batch.",
  project_create: "Create a local project folder exclusively; its parent must exist. Returns its canonical absolute path. Existing files and folders are never overwritten. CLI/MCP resolve path relative to their working directory. Does not open or switch the current drawing and changes no drawing revision, lease or history. Not allowed inside a scene batch.",
  page_create: "Create a standard empty .excalidraw file exclusively; its parent folder must exist. Returns its canonical absolute path. Existing files, folders, live document owners and recovery journals are protected; RECOVERY_EXISTS means open and recover that drawing before reusing its path. CLI/MCP resolve path relative to their working directory. Use --file PATH to open or edit the new page; creation does not switch the current drawing or change its revision, lease or history. Not allowed inside a scene batch.",
  import_file: "Replace this document's scene from a file in one undo step. Keeps the current file and service identity; use --file PATH to open another running document.",
  discard_changes: "Discard unsaved edits and recovery data, reload current disk contents, and clear history without changing the file or service identity.",
  begin_text_edit: "Begin one text edit owned by this persistent connection. An active session returns BUSY. hitTest finds a text or bindable container at world coordinates. Disconnect commits the latest draft.",
  preview_font: "Preview a font on the current selection or this connection's active text edit without changing saved content, defaults, dirty status, or history. Pass null to discard. Source preview limits apply. Selection, tool, view, lease or content changes clear the preview; commit with the existing changeFontFamily action. Keep the connection open while previewing.",
  preview_opacity: "Preview source opacity on the current selection or this connection's owned text edit without changing canonical content, saved/exported files, defaults, preferences, dirty status or Undo/Redo. Supply a previewId for this interaction and opacity in [0,100], with required expectedRevision and optional expectedSelection. Returns {previewId,opacityPreview:{previewId,opacity,revision}|null,revision}; the marker revision identifies this presentation publication. A different revision-changing operation invalidates the preview. Numeric previews reject active gestures, view mode, foreign leases and conflicting font/opacity previews. Send opacity:null to cancel only the same connection's matching previewId; stale/foreign cancellation is a no-op. Commit once with the existing run_action changeOpacity, guarded by the last accepted preview revision and original expectedSelection. Source opacity actions capture immediately; this presentation adapter deliberately defers canonical capture until that final action. Keep one connection open and await dependent replies; never replay a stale preview after invalidation.",
  get_font_picker: "Read font-picker rows in source order: scene-used fonts first, then available fonts alphabetically. Deprecated fonts appear only when used; internal and fallback fonts stay hidden. Optional query matches trimmed, case-insensitive names. Returns fonts with value/text/scene/deprecated/icon, normalized three topPicks, defaultTopPicks, customized and revision. This does not change selection, an active preview, text editing or drawing history.",
  set_font_top_picks: "Set the font-picker strip order using public fontFamilies, including deprecated fonts, or pass [] to reset. Unknown, internal and fallback families are rejected. Source restoration removes duplicates, keeps at most three choices, and pads remaining visible slots with defaults. An explicit default order remains customized. This is a shared local preference and changes neither the current font/default drawing style nor selection, active preview/text lease, saved content or undo/redo. Use preview_font and changeFontFamily to preview or apply a font.",
  finish_text_edit: "Finish the owned text edit, or cancel changes since its latest durable formatting checkpoint. Without formatting, cancel restores the pre-edit scene. takeover:true explicitly finishes another client's lease.",
};
export function isPrivateRuntimeDirectory(path: string, uid: number) {
  try {
    const directory = lstatSync(path);
    return directory.isDirectory() && directory.uid === uid && (directory.mode & 0o7777) === 0o700
      && realpathSync(path) === resolve(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return false;
    throw error;
  }
}
export function runtimeDirectory() {
  if (process.env.XDG_RUNTIME_DIR) return join(process.env.XDG_RUNTIME_DIR, "cutboard-native");
  const uid = process.getuid?.();
  if (process.platform === "linux" && uid !== undefined) {
    const directory = `/run/user/${uid}`;
    if (isPrivateRuntimeDirectory(directory, uid)) return join(directory, "cutboard-native");
  }
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "cutboard-native", "cutboard-native");
}
export function defaultSocketPath(file?: string) {
  if (process.env.CUTBOARD_SOCKET) return process.env.CUTBOARD_SOCKET;
  const suffix = file ? createHash("sha256").update(editableDocumentPath(file)).digest("hex").slice(0, 16) : "default";
  return join(runtimeDirectory(), `${suffix}.sock`);
}
export function defaultDocumentPath() { return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "cutboard-native", "Untitled.excalidraw"); }
export function recoveryJournalPath(file: string) { return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "cutboard-native", "recovery", `${createHash("sha256").update(editableDocumentPath(file)).digest("hex")}.json`); }
export const recoveryJournalSchema = z.object({ version: z.literal(1), filePath: z.string(), diskHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(), savedHash: z.string().regex(/^[a-f0-9]{64}$/), document: z.unknown(), updatedAt: z.number().finite(), textEdit: z.object({ beforeElements: z.array(z.object({ id: z.string() }).passthrough()), createdIds: z.array(z.string()), selectedIds: z.array(z.string()) }).optional() });

export const frameChildrenSchema = ids.default([]);
const elementMetadataSchema = z.object({ version: z.number().int().nonnegative(), versionNonce: z.number().int(), updated: z.number().int() });
type ElementMetadata = z.infer<typeof elementMetadataSchema> & { id: string };

/** Validate source-generated counters before a scene or history transaction commits. */
export function assertElementMetadata(elements: readonly ElementMetadata[]) {
  let sceneVersion = 0;
  for (const element of elements) {
    if (!Number.isSafeInteger(element.version) || element.version < 1) {
      if (Number.isFinite(element.version) && element.version > Number.MAX_SAFE_INTEGER) throw new EngineError("VERSION_EXHAUSTED", `Element ${element.id} has exhausted its safe version counter; this edit was not committed.`);
      throw new EngineError("INVALID_ELEMENT_METADATA", `Element ${element.id} version must be a positive safe integer.`);
    }
    for (const field of ["versionNonce", "updated"] as const) {
      if (!Number.isSafeInteger(element[field])) throw new EngineError("INVALID_ELEMENT_METADATA", `Element ${element.id} ${field} must be a finite safe integer.`);
    }
    sceneVersion += element.version;
    if (!Number.isSafeInteger(sceneVersion)) throw new EngineError("VERSION_EXHAUSTED", "The scene has exhausted its safe aggregate version counter; this edit was not committed.");
  }
}

export const elementFieldsSchema = z.object({
  ...elementMetadataSchema.partial().shape,
  type: z.enum(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image", "frame", "magicframe", "embeddable", "iframe", "stickynote"]).optional(),
  id: z.string().min(1).optional(), x: number.optional(), y: number.optional(), width: number.nonnegative().optional(), height: number.nonnegative().optional(), angle: number.optional(),
  strokeColor: z.string().optional(), backgroundColor: z.string().optional(), strokeWidth: number.nonnegative().max(1000).optional(), roughness: number.min(0).max(2).optional(), opacity: number.min(0).max(100).optional(),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(), strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  fontSize: number.positive().max(10000).optional(), fontFamily: fontFamilySchema.optional(), lineHeight: number.positive().optional(), text: z.string().optional(), originalText: z.string().optional(),
  textAlign: z.enum(["left", "center", "right"]).optional(), verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  points: z.array(z.tuple([number, number])).max(1_000_000).optional(), pressures: z.array(number).optional(), groupIds: ids.optional(), frameId: z.string().nullable().optional(),
  locked: z.boolean().optional(), isDeleted: z.boolean().optional(),
}).passthrough();

export function editableDocumentPath(path: string) {
  const absolute = resolve(path), extension = extname(absolute).toLowerCase();
  const editable = [".png", ".svg"].includes(extension) ? absolute.slice(0, -extension.length) + ".excalidraw" : absolute;
  return canonicalFilePath(editable);
}

export function canonicalFilePath(path: string) {
  const absolute = resolve(path);
  let ancestor = absolute;
  const missing: string[] = [];
  for (;;) {
    try { return join(realpathSync(ancestor), ...missing.reverse()); }
    catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) return absolute;
      missing.push(basename(ancestor)); ancestor = parent;
    }
  }
}
