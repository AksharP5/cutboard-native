import { isAbsolute } from "node:path";

/** Local links identify one persisted document and one element or group. */
export function parseDeepLink(value: string) {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("Invalid Cutboard Native URL."); }
  if (url.protocol !== "cutboard-native:" || url.hostname !== "element" || url.username || url.password || url.port || (url.pathname && url.pathname !== "/") || url.hash) {
    throw new Error("Expected cutboard-native://element?document=ABSOLUTE_PATH&id=ID&type=element|group.");
  }
  const allowed = new Set(["document", "id", "type"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) throw new Error(`Invalid or repeated Cutboard Native URL parameter: ${key}.`);
  }
  const file = url.searchParams.get("document");
  const id = url.searchParams.get("id");
  const type = url.searchParams.get("type");
  if (!file || !isAbsolute(file) || file.includes("\0")) throw new Error("Cutboard Native URL document must be an absolute local file path.");
  if (!id || id.includes("\0")) throw new Error("Cutboard Native URL must include an element or group id.");
  if (type !== "element" && type !== "group") throw new Error("Cutboard Native URL type must be element or group.");
  return { file, id, type };
}
