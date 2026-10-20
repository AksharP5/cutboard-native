import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { z } from "zod";

const object = z.record(z.string(), z.unknown());
const number = z.number().finite();
const ids = z.array(z.string().min(1)).max(100_000);
const revision = { expectedRevision: z.number().int().nonnegative().optional() };
const command = <T extends z.ZodRawShape>(shape: T) => z.object({ ...shape, ...revision });
const empty = command({});
const selection = command({ ids: ids.optional() });
export const tools = ["selection", "lasso", "rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image", "eraser", "hand", "frame", "magicframe", "stickynote", "embeddable", "laser", "autoshape", "bucketfill"] as const;
export const commandSchemas = {
  commands: empty,
  get_actions: empty,
  run_action: command({ name: z.string(), data: z.unknown().optional() }),
  get_tools: empty,
  get_stats: command({ ids: ids.optional() }),
  search: command({ query: z.string(), caseSensitive: z.boolean().default(false) }),
  set_interface: command({ fullscreen: z.boolean().optional(), commandPaletteOpen: z.boolean().optional(), zenMode: z.boolean().optional(), viewMode: z.boolean().optional(), statsOpen: z.boolean().optional(), searchOpen: z.boolean().optional(), shortcutsOpen: z.boolean().optional(), hyperlinkOpen: z.boolean().optional(), shapeSwitchOpen: z.boolean().optional() }),
  bucket_fill: command({ x: number, y: number, style: object.optional() }),
  crop_image: command({ id: z.string(), handle: z.enum(["n", "s", "e", "w", "nw", "ne", "se", "sw"]), x: number, y: number, naturalWidth: number.positive(), naturalHeight: number.positive(), maintainAspectRatio: z.boolean().optional(), fromCenter: z.boolean().optional() }),
  uncrop_image: command({ id: z.string() }),
  ping: empty,
  get_state: command({ sinceRevision: z.number().int().optional() }),
  get_scene: command({ ids: ids.optional(), includeDeleted: z.boolean().optional(), type: z.string().optional() }),
  get_selection: empty,
  subscribe: command({ incremental: z.boolean().optional() }),
  create_elements: command({ elements: z.array(object).min(1).max(10_000) }),
  update_elements: command({ updates: z.array(z.object({ id: z.string(), fields: object })).min(1).max(10_000) }),
  delete_elements: selection,
  connect: command({ fromId: z.string(), toId: z.string(), label: z.string().optional(), elbowed: z.boolean().optional(), style: object.optional() }),
  add_image: command({ path: z.string().min(1), x: number.default(0), y: number.default(0), width: number.positive().optional() }),
  paste_image: command({ data: z.string().min(4).max(44_739_244).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "Expected base64 image data"), mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml", "image/avif"]), x: number.default(0), y: number.default(0), width: number.positive().optional() }),
  begin_text_edit: command({ id: z.string().optional(), x: number.default(0), y: number.default(0), style: object.optional() }),
  update_text: command({ sessionId: z.string(), text: z.string() }),
  finish_text_edit: command({ sessionId: z.string(), cancel: z.boolean().optional() }),
  add_text: command({ text: z.string(), x: number.optional(), y: number.optional(), containerId: z.string().optional(), style: object.optional() }),
  copy: selection,
  cut: selection,
  paste: command({ text: z.string(), x: number.default(0), y: number.default(0) }),
  duplicate: command({ ids: ids.optional(), dx: number.default(20), dy: number.default(20) }),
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
  set_tool: command({ tool: z.enum(tools) }),
  set_style: command({ style: object }),
  set_viewport: command({ width: number.positive().optional(), height: number.positive().optional(), zoom: number.min(0.05).max(30).optional(), scrollX: number.optional(), scrollY: number.optional(), theme: z.enum(["light", "dark"]).optional(), gridSize: number.positive().nullable().optional() }),
  import_file: command({ path: z.string().min(1) }),
  save: command({ path: z.string().min(1).optional(), force: z.boolean().optional() }),
  export_file: command({ format: z.enum(["excalidraw", "svg", "png"]), path: z.string().optional(), ids: ids.optional() }),
  library_get: empty,
  library_add: command({ ids: ids.optional(), name: z.string().optional() }),
  library_remove: command({ id: z.string() }),
  library_insert: command({ id: z.string(), x: number.default(0), y: number.default(0) }),
  library_import: command({ path: z.string() }),
  library_export: command({ path: z.string() }),
  "ui.pointer": command({ phase: z.enum(["down", "move", "up"]), x: number, y: number, button: z.number().int().optional(), pressure: number.min(0).max(1).optional(), shift: z.boolean().optional(), alt: z.boolean().optional(), ctrl: z.boolean().optional(), clickCount: z.number().int().optional() }),
  "ui.key": command({ key: z.string(), text: z.string().optional(), ctrl: z.boolean().optional(), shift: z.boolean().optional(), alt: z.boolean().optional() }),
  "ui.scroll": command({ deltaX: number.default(0), deltaY: number.default(0), zoom: number.min(0.05).max(30).optional() }),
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
  get_state: "Read the complete document, UI state, rendered layers, revision, and save status. Pass sinceRevision to avoid unchanged snapshots.",
  get_scene: "Read Excalidraw elements, files, and app state. Optional element ids or type filter.",
  create_elements: "Create upstream Excalidraw element skeletons. Supports labels and bound arrow endpoints. The entire call is one undo step.",
  update_elements: "Patch elements by stable id. Batches validate and commit atomically. Geometry updates recalculate bound elements.",
  batch: "Execute document commands atomically in one shared undo step. A failure rolls back the entire batch.",
  connect: "Connect two existing shapes with an upstream bound arrow and optional label.",
  undo: "Undo the last shared document edit, including edits made by the human or another agent.",
  save: "Atomically save the current document. Detects external file changes unless force is explicitly true.",
};
export function runtimeDirectory() { return join(process.env.XDG_RUNTIME_DIR || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "cutboard-native"), "cutboard-native"); }
export function defaultSocketPath(file?: string) {
  if (process.env.CUTBOARD_SOCKET) return process.env.CUTBOARD_SOCKET;
  const suffix = file ? createHash("sha256").update(editableDocumentPath(file)).digest("hex").slice(0, 16) : "default";
  return join(runtimeDirectory(), `${suffix}.sock`);
}
export function defaultDocumentPath() { return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "cutboard-native", "Untitled.excalidraw"); }

export const elementFieldsSchema = z.object({
  type: z.enum(["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "image", "frame", "magicframe", "embeddable", "iframe", "stickynote"]).optional(),
  id: z.string().min(1).optional(), x: number.optional(), y: number.optional(), width: number.nonnegative().optional(), height: number.nonnegative().optional(), angle: number.optional(),
  strokeColor: z.string().optional(), backgroundColor: z.string().optional(), strokeWidth: number.nonnegative().max(1000).optional(), roughness: number.min(0).max(2).optional(), opacity: number.min(0).max(100).optional(),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(), strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  fontSize: number.positive().max(10000).optional(), fontFamily: number.int().positive().optional(), lineHeight: number.positive().optional(), text: z.string().optional(), originalText: z.string().optional(),
  textAlign: z.enum(["left", "center", "right"]).optional(), verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  points: z.array(z.tuple([number, number])).max(1_000_000).optional(), pressures: z.array(number).optional(), groupIds: ids.optional(), frameId: z.string().nullable().optional(),
  locked: z.boolean().optional(), isDeleted: z.boolean().optional(),
}).passthrough();

export function editableDocumentPath(path: string) {
  const absolute = resolve(path), extension = extname(absolute).toLowerCase();
  return [".png", ".svg"].includes(extension) ? absolute.slice(0, -extension.length) + ".excalidraw" : absolute;
}
