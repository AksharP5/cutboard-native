import type { DocumentStore } from "./document";

export type DocumentSnapshot = Extract<Awaited<ReturnType<DocumentStore["snapshot"]>>, { document: object }>;

function records<T>(previous: Map<string, string>, entries: readonly (readonly [string, T])[], signature: (value: T) => string) {
  const next = new Map<string, string>();
  const upsert: T[] = [];
  for (const [id, value] of entries) {
    const fingerprint = signature(value);
    next.set(id, fingerprint);
    if (previous.get(id) !== fingerprint) upsert.push(value);
  }
  const removed = [...previous.keys()].filter(id => !next.has(id));
  previous.clear();
  for (const [id, fingerprint] of next) previous.set(id, fingerprint);
  return { upsert, removed };
}

const changedOrder = (before: readonly string[], after: readonly string[]) =>
  before.length !== after.length || before.some((id, index) => id !== after[index]);

/** One ordered stream cursor. Fingerprints retain values, not mutable scene references. */
export class StateSubscription {
  private readonly elements = new Map<string, string>();
  private readonly layers = new Map<string, string>();
  private readonly files = new Map<string, string>();
  private readonly outlines = new Map<string, string>();
  private elementOrder: string[] = [];
  private layerOrder: string[] = [];
  private outlineOrder: string[] = [];
  private appState = "";
  private extras = "";
  private revision: number;

  constructor(initial: DocumentSnapshot) {
    this.revision = initial.revision;
    this.encode(initial);
  }

  encode(state: DocumentSnapshot) {
    const { document, layers, ...metadata } = state;
    const { selectionOutlines, ...ui } = metadata.ui;
    const outlineOrder = selectionOutlines.map(outline => outline.id);
    const outlineChanges = records(this.outlines, selectionOutlines.map(outline => [outline.id, outline] as const), JSON.stringify);
    const elementOrder = document.elements.map(element => element.id);
    const layerOrder = layers.map(layer => layer.id);
    const elementChanges = records(this.elements, document.elements.map(element => [element.id, element] as const), JSON.stringify);
    const layerChanges = records(this.layers, layers.map(layer => [layer.id, layer] as const), layer => layer.version);
    const fileChanges = records(this.files, Object.entries(document.files).map(([id, value]) => [id, { id, value }] as const), file => JSON.stringify(file.value));
    const appState = JSON.stringify(document.appState);
    const { elements: _, appState: __, files: ___, ...extras } = document;
    const encodedExtras = JSON.stringify(extras);
    const patch = {
      ...metadata, ui, baseRevision: this.revision,
      selectionOutlines: { ...outlineChanges, ...(changedOrder(this.outlineOrder, outlineOrder) ? { order: outlineOrder } : {}) },
      document: {
        elements: { ...elementChanges, ...(changedOrder(this.elementOrder, elementOrder) ? { order: elementOrder } : {}) },
        ...(appState !== this.appState ? { appState: document.appState } : {}),
        files: { upsert: Object.fromEntries(fileChanges.upsert.map(file => [file.id, file.value])), removed: fileChanges.removed },
        ...(encodedExtras !== this.extras ? { extras } : {}),
      },
      layers: { ...layerChanges, ...(changedOrder(this.layerOrder, layerOrder) ? { order: layerOrder } : {}) },
    };
    this.revision = state.revision;
    this.elementOrder = elementOrder;
    this.layerOrder = layerOrder;
    this.outlineOrder = outlineOrder;
    this.appState = appState;
    this.extras = encodedExtras;
    return { event: "patch" as const, patch };
  }
}
