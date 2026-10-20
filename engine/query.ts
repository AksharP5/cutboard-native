import {
  getCommonBounds, getElementBounds, getFrameLikeTitle, getNonDeletedElements,
  isFrameLikeElement, isTextElement,
} from "./upstream.ts";
import type { BinaryFiles, ExcalidrawElement } from "./upstream.ts";

export function searchDocument(elements: readonly ExcalidrawElement[], query: string, caseSensitive = false) {
  const live = getNonDeletedElements(elements);
  const map = new Map(live.map(element => [element.id, element]));
  const matches: {
    id: string; type: ExcalidrawElement["type"]; text: string; index: number;
    ranges: [number, number][]; bounds: ReturnType<typeof getElementBounds>; containerId?: string;
  }[] = [];
  if (!query) return { query, matches };
  const escaped = query.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  const regex = new RegExp(escaped, caseSensitive ? "g" : "gi");
  // Match upstream SearchMenu's order and searchable source text. Wrapped
  // display lines must not introduce artificial spaces or break a query.
  const frames = live.filter(isFrameLikeElement).sort((a, b) => a.y - b.y);
  const texts = live.filter(isTextElement).sort((a, b) => a.y - b.y);
  for (const element of [...frames, ...texts]) {
    const text = isTextElement(element) ? element.originalText : getFrameLikeTitle(element);
    for (const match of text.matchAll(regex)) {
      matches.push({
        id: element.id, type: element.type, text, index: match.index,
        ranges: [[match.index, match.index + match[0].length]], bounds: getElementBounds(element, map),
        ...(isTextElement(element) && element.containerId ? { containerId: element.containerId } : {}),
      });
    }
  }
  return { query, matches };
}

export function documentStats(elements: readonly ExcalidrawElement[], files: BinaryFiles, selectedIds: readonly string[] = []) {
  const live = getNonDeletedElements(elements);
  const map = new Map(live.map(element => [element.id, element]));
  const ids = new Set(selectedIds);
  const selected = live.filter(element => ids.has(element.id));
  const byType: Partial<Record<ExcalidrawElement["type"], number>> = {};
  const groups = new Set<string>();
  const imageIds = new Set<string>();
  for (const element of live) {
    byType[element.type] = (byType[element.type] ?? 0) + 1;
    for (const group of element.groupIds) groups.add(group);
    if (element.type === "image" && element.fileId) imageIds.add(element.fileId);
  }
  const bounds = getCommonBounds(live, map);
  const selectionBounds = getCommonBounds(selected, map);
  const referencedFiles = Object.fromEntries(Object.entries(files).filter(([id]) => imageIds.has(id)));
  return {
    elements: live.length, selected: selected.length, byType, bounds, selectionBounds,
    width: Math.round(bounds[2]) - Math.round(bounds[0]), height: Math.round(bounds[3]) - Math.round(bounds[1]),
    images: byType.image ?? 0, groups: groups.size, frames: (byType.frame ?? 0) + (byType.magicframe ?? 0),
    sceneBytes: Buffer.byteLength(JSON.stringify({ elements: live, files: referencedFiles })),
  };
}
