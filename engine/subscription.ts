import { elementJson } from "./element-json";
import type { DocumentStore } from "./document";

export type DocumentSnapshot = Extract<Awaited<ReturnType<DocumentStore["snapshot"]>>, { document: object }>;
type EmbedPlan = DocumentSnapshot["ui"]["embeds"][number];
export type EmbedUpsert = Omit<EmbedPlan, "resolution"> & { resolution?: EmbedPlan["resolution"] };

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

/** One ordered stream cursor. Fingerprints retain serialized values, not mutable scene references. */
export class StateSubscription {
  private readonly elements = new Map<string, string>();
  private readonly layers = new Map<string, string>();
  private readonly files = new Map<string, { dataURL: string; metadata: string }>();
  private readonly outlines = new Map<string, string>();
  private readonly embedLayouts = new Map<string, string>();
  private readonly embedResolutions = new Map<string, string>();
  private elementOrder: string[] = [];
  private layerOrder: string[] = [];
  private outlineOrder: string[] = [];
  private embedOrder: string[] = [];
  private appState = "";
  private extras = "";
  private revision: number;
  private readonly embedPatches: boolean;

  constructor(initial: DocumentSnapshot, options: { embedPatches?: boolean } = {}) {
    this.embedPatches = options.embedPatches === true;
    this.revision = initial.revision;
    this.encode(initial);
  }

  private encodeFiles(files: DocumentSnapshot["document"]["files"]) {
    const upsert: [string, typeof files[string]][] = [];
    const removed = [...this.files.keys()].filter(id => !Object.hasOwn(files, id));
    for (const id of removed) this.files.delete(id);
    for (const [id, file] of Object.entries(files)) {
      // Image bytes are immutable strings; only metadata needs JSON fingerprints
      // to detect changes inside mutable extension fields.
      const { dataURL, ...metadata } = file;
      const fingerprint = JSON.stringify(metadata);
      const previous = this.files.get(id);
      if (!previous || previous.dataURL !== dataURL || previous.metadata !== fingerprint) upsert.push([id, file]);
      this.files.set(id, { dataURL, metadata: fingerprint });
    }
    return { upsert: Object.fromEntries(upsert), removed };
  }

  private encodeEmbeds(embeds: readonly EmbedPlan[]) {
    const embedOrder = embeds.map(embed => embed.id);
    const embedEntries = embeds.map(embed => [embed.id, embed] as const);
    const embedLayouts = records(this.embedLayouts, embedEntries, ({ resolution: _, ...layout }) => JSON.stringify(layout));
    const embedResolutions = records(this.embedResolutions, embedEntries, embed => JSON.stringify(embed.resolution));
    const resolutionIds = new Set(embedResolutions.upsert.map(embed => embed.id));
    const changedEmbeds = new Set([...embedLayouts.upsert, ...embedResolutions.upsert].map(embed => embed.id));
    const embedUpsert: EmbedUpsert[] = [];
    for (const embed of embeds) {
      if (!changedEmbeds.has(embed.id)) continue;
      const { resolution, ...layout } = embed;
      embedUpsert.push({ ...layout, ...(resolutionIds.has(embed.id) ? { resolution } : {}) });
    }
    const changes = { upsert: embedUpsert, removed: embedLayouts.removed, ...(changedOrder(this.embedOrder, embedOrder) ? { order: embedOrder } : {}) };
    this.embedOrder = embedOrder;
    return changes;
  }

  encode(state: DocumentSnapshot) {
    const { document, layers, ...metadata } = state;
    const { selectionOutlines, embeds, ...ui } = metadata.ui;
    const embedChanges = this.embedPatches ? this.encodeEmbeds(embeds) : null;
    const outlineOrder = selectionOutlines.map(outline => outline.id);
    const outlineChanges = records(this.outlines, selectionOutlines.map(outline => [outline.id, outline] as const), JSON.stringify);
    const elementOrder = document.elements.map(element => element.id);
    const layerOrder = layers.map(layer => layer.id);
    const elementChanges = records(this.elements, document.elements.map(element => [element.id, element] as const), elementJson);
    const layerChanges = records(this.layers, layers.map(layer => [layer.id, layer] as const), layer => layer.version);
    const fileChanges = this.encodeFiles(document.files);
    const appState = JSON.stringify(document.appState);
    const { elements: _, appState: __, files: ___, ...extras } = document;
    const encodedExtras = JSON.stringify(extras);
    const patch = {
      ...metadata, ui: this.embedPatches ? ui : { ...ui, embeds }, baseRevision: this.revision,
      selectionOutlines: { ...outlineChanges, ...(changedOrder(this.outlineOrder, outlineOrder) ? { order: outlineOrder } : {}) },
      ...(embedChanges ? { embeds: embedChanges } : {}),
      document: {
        elements: { ...elementChanges, ...(changedOrder(this.elementOrder, elementOrder) ? { order: elementOrder } : {}) },
        ...(appState !== this.appState ? { appState: document.appState } : {}),
        files: fileChanges,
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
