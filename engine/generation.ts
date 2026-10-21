import { randomUUID } from "node:crypto";
import type App from "@excalidraw/excalidraw/components/App";
import type { GenerateDiagramToCode } from "@excalidraw/excalidraw/types";
import type { ExcalidrawIframeElement, MagicGenerationData, NonDeleted } from "@excalidraw/element/types";
import { z } from "zod";
import { EngineError } from "./protocol";
import { isIframeElement, isMagicFrameElement, type AppState, type Scene } from "./upstream";

type ProviderContext = Parameters<GenerateDiagramToCode>[0];
type TerminalData = Exclude<MagicGenerationData, { status: "pending" }>;
type Iframe = NonDeleted<ExcalidrawIframeElement>;
export type GenerationStream = { sequence: number; html: string };
export type GenerationHost = {
  scene(): Scene;
  insertIframe(position: Parameters<App["insertIframeElement"]>[0]): Iframe;
  /** Atomically update the latest canonical id, preserve unrelated customData, and clear generationData for pending. */
  updateGeneration(id: string, data: MagicGenerationData): void;
  selectIframe(id: string): void;
};
export type GenerationContext = Pick<ProviderContext, "frame" | "children"> & { jobId: string; iframe: Iframe };
type Outcome = { jobId: string; iframeId: string; data: TerminalData };
type Job = {
  id: string; owner: string; frameId: string; iframeId: string;
  phase: "pending" | "finishing" | "cancelled";
  completion: ReturnType<typeof Promise.withResolvers<{ html: string }>>;
  partial: NonNullable<ProviderContext["onPartial"]>;
  running: Promise<void>;
  terminal: TerminalData | null;
  hostFailure: { error: unknown } | null;
};
type SourceHost = {
  plugins: { diagramToCode: { generate: GenerateDiagramToCode } };
  scene: Scene;
  magicGenerations: Map<string, MagicGenerationData>;
  insertIframeElement: GenerationHost["insertIframe"];
  updateMagicGeneration(input: { frameElement: ExcalidrawIframeElement; data: MagicGenerationData }): void;
  setState(update: Partial<AppState>): void;
  setActiveTool(tool: { type: "magicframe" }): void;
  getHTMLIFrameElement(): { contentWindow: { postMessage(message: unknown, origin: string): void } };
};
type SourceGenerate = (this: SourceHost, frame: ProviderContext["frame"], source: "button" | "upstream") => Promise<void>;
const partialMessage = z.object({ type: z.literal("excalidraw:diagramToCode:partial"), html: z.string() });
let sourceGenerate: Promise<SourceGenerate> | undefined;

function loadSourceGenerate() {
  return sourceGenerate ??= import("@excalidraw/excalidraw/components/App").then(({ default: App }) => {
    const method: unknown = Reflect.get(App.prototype, "onMagicFrameGenerate");
    if (typeof method !== "function") throw new EngineError("UPSTREAM_HOST_CHANGED", "Upstream diagram generation method changed");
    return method as SourceGenerate;
  });
}

/** Source generation orchestration; callers serialize begin/partial/finish/cancel with document mutations. */
export class GenerationController {
  private readonly generations = new Map<string, MagicGenerationData>();
  private readonly streams = new Map<string, GenerationStream>();
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly host: GenerationHost) {}

  get runtime(): ReadonlyMap<string, MagicGenerationData> { return this.generations; }

  list(owner: string) {
    return [...this.jobs.values()].filter(job => job.phase === "pending" && this.pendingTarget(job)).map(job => ({
      jobId: job.id, frameId: job.frameId, iframeId: job.iframeId, owned: job.owner === owner,
    }));
  }

  claim(jobId: string, owner: string) {
    if (!owner) throw new EngineError("INVALID_PARAMS", "A generation owner is required");
    const job = this.jobs.get(jobId);
    if (!job || job.phase !== "pending" || !this.pendingTarget(job)) throw new EngineError("GENERATION_STALE", "This generation is no longer pending");
    job.owner = owner;
    return { jobId, frameId: job.frameId, iframeId: job.iframeId, owned: true };
  }

  stream(iframeId: string): GenerationStream | null {
    const value = this.streams.get(iframeId);
    return value ? { ...value } : null;
  }

  begin(frameId: string, owner: string): Promise<GenerationContext>;
  begin(frameId: string, owner: string, source: "upstream"): Promise<GenerationContext | null>;
  async begin(frameId: string, owner: string, source: "button" | "upstream" = "button"): Promise<GenerationContext | null> {
    if (!owner) throw new EngineError("INVALID_PARAMS", "A generation owner is required");
    const generate = await loadSourceGenerate();
    const frame = this.host.scene().getNonDeletedElement(frameId);
    if (!frame || !isMagicFrameElement(frame)) throw new EngineError("INVALID_FRAME", "Choose an existing magic frame");

    const completion = Promise.withResolvers<{ html: string }>();
    let iframe: Iframe | undefined, context: ProviderContext | undefined, job: Job | undefined, sourceError: string | undefined;
    let drawingFallback = false;
    const values: SourceHost = {
      get scene() { return controller.host.scene(); },
      magicGenerations: this.generations,
      plugins: { diagramToCode: { generate: props => { context = props; return completion.promise; } } },
      insertIframeElement: position => { iframe = this.host.insertIframe(position); return iframe; },
      updateMagicGeneration: ({ frameElement, data }) => {
        if (data.status === "pending") {
          this.host.updateGeneration(frameElement.id, data);
          this.generations.set(frameElement.id, data);
          return;
        }
        if (!job || job.phase !== "finishing" || this.jobs.get(job.id) !== job) return;
        if (job.hostFailure) throw job.hostFailure.error;
        if (!this.pendingTarget(job)) return;
        try { this.host.updateGeneration(job.iframeId, data); }
        catch (error) { job.hostFailure = { error }; throw error; }
        job.terminal = structuredClone(data);
        this.generations.set(job.iframeId, structuredClone(data));
      },
      setState: update => {
        if (Object.keys(update).some(key => key !== "errorMessage" && key !== "selectedElementIds")) {
          throw new EngineError("UPSTREAM_HOST_CHANGED", "Diagram generation changed its state updates");
        }
        if (typeof update.errorMessage === "string") sourceError = update.errorMessage;
        if (update.selectedElementIds) {
          const ids = Object.keys(update.selectedElementIds).filter(id => update.selectedElementIds![id]);
          if (ids.length !== 1 || ids[0] !== iframe?.id) throw new EngineError("UPSTREAM_HOST_CHANGED", "Diagram generation changed its selection");
          this.host.selectIframe(ids[0]!);
        }
      },
      setActiveTool: tool => {
        if (tool.type !== "magicframe") throw new EngineError("UPSTREAM_HOST_CHANGED", "Empty generation changed its drawing tool");
        drawingFallback = true;
      },
      getHTMLIFrameElement: () => ({ contentWindow: { postMessage: message => {
        const { html } = partialMessage.parse(message);
        if (!job || job.phase !== "pending" || this.jobs.get(job.id) !== job || !this.pendingTarget(job)) return;
        const previous = this.streams.get(job.iframeId);
        // The source pending shell ignores snapshots no longer than its written prefix.
        if (html.length <= (previous?.html.length ?? 0)) return;
        if (previous && !html.startsWith(previous.html)) throw new EngineError("GENERATION_STREAM_CHANGED", "Partial HTML must append to the previously accepted document");
        this.streams.set(job.iframeId, { sequence: (previous?.sequence ?? 0) + 1, html });
      } } }),
    };
    const controller = this;
    const sourceHost = new Proxy(values, { get(target, key, receiver) {
      if (!Object.hasOwn(target, key)) throw new EngineError("UPSTREAM_HOST_CHANGED", `Diagram generation requires a new host property: ${String(key)}`);
      return Reflect.get(target, key, receiver);
    } });
    const running = generate.call(sourceHost, frame, source);
    if (!iframe || !context?.onPartial) {
      try { await running; }
      finally { if (iframe) this.generations.delete(iframe.id); }
      if (source === "upstream" && drawingFallback) return null;
      throw new EngineError("GENERATION_NOT_STARTED", sourceError ?? "Upstream did not start diagram generation");
    }
    job = { id: randomUUID(), owner, frameId: context.frame.id, iframeId: iframe.id, phase: "pending", completion,
      partial: context.onPartial, running, terminal: null, hostFailure: null };
    this.jobs.set(job.id, job);
    const currentIframe = this.pendingTarget(job);
    if (!currentIframe) {
      await this.stop(job, false);
      throw new EngineError("GENERATION_STALE", "The generation target was not published as a pending iframe");
    }
    return { jobId: job.id, iframe: structuredClone(currentIframe), frame: structuredClone(context.frame), children: structuredClone(context.children) };
  }

  partial(jobId: string, owner: string, html: string) {
    const job = this.owned(jobId, owner), before = this.streams.get(job.iframeId)?.sequence ?? 0;
    if (!this.pendingTarget(job)) throw new EngineError("GENERATION_STALE", "The generation target changed");
    job.partial(html);
    const stream = this.stream(job.iframeId);
    return { iframeId: job.iframeId, changed: (stream?.sequence ?? 0) !== before, stream };
  }

  async finish(jobId: string, owner: string, result: { html: string } | { error: Error }): Promise<Outcome> {
    const job = this.owned(jobId, owner);
    if (!this.pendingTarget(job)) {
      await this.stop(job, false);
      throw new EngineError("GENERATION_STALE", "The generation target changed before completion");
    }
    job.phase = "finishing";
    if ("html" in result) job.completion.resolve(result); else job.completion.reject(result.error);
    try {
      await job.running;
      if (!job.terminal) throw new EngineError("GENERATION_STALE", "The generation was cancelled or its target changed");
      return { jobId, iframeId: job.iframeId, data: structuredClone(job.terminal) };
    } catch (error) {
      if (job.hostFailure) this.markCommitFailure(job, job.hostFailure.error);
      throw error;
    } finally {
      this.jobs.delete(job.id); this.streams.delete(job.iframeId);
      if (!job.terminal && this.generations.get(job.iframeId)?.status === "pending") this.generations.delete(job.iframeId);
    }
  }

  async cancel(jobId: string, owner: string) { return this.stop(this.owned(jobId, owner), true); }

  async releaseOwner(owner: string) {
    return Promise.all([...this.jobs.values()].filter(job => job.owner === owner).map(job => this.stop(job, true)));
  }

  /** Undo/deletion/overridden generation data abandon pending work without writing to its target. */
  async reconcile() {
    const stopped = await Promise.all([...this.jobs.values()].filter(job => !this.pendingTarget(job)).map(job => this.stop(job, false)));
    if (!this.generations.size) return stopped;
    const scene = this.host.scene();
    for (const id of this.generations.keys()) {
      const element = scene.getNonDeletedElement(id);
      if (!element || !isIframeElement(element)) { this.generations.delete(id); this.streams.delete(id); }
    }
    return stopped;
  }

  /** Call before replacing a document, even when imported elements reuse pending target ids. */
  async reset() {
    const stopped = await Promise.all([...this.jobs.values()].map(job => this.stop(job, false)));
    this.generations.clear(); this.streams.clear();
    return stopped;
  }

  private owned(jobId: string, owner: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.phase !== "pending") throw new EngineError("GENERATION_STALE", "This generation is no longer pending");
    if (job.owner !== owner) throw new EngineError("BUSY", "This generation belongs to another connected client");
    return job;
  }

  private pendingTarget(job: Job) {
    const element = this.host.scene().getNonDeletedElement(job.iframeId);
    if (!element || !isIframeElement(element) || element.customData?.generationData != null ||
      this.generations.get(job.iframeId)?.status !== "pending") return null;
    return element;
  }

  private async stop(job: Job, persist: boolean) {
    const live = this.pendingTarget(job);
    job.phase = "cancelled"; this.jobs.delete(job.id); this.streams.delete(job.iframeId);
    const data: TerminalData = { status: "error", code: "ERR_GENERATION_INTERRUPTED" };
    try {
      if (persist && live) { this.host.updateGeneration(job.iframeId, data); this.generations.set(job.iframeId, data); }
      else this.generations.delete(job.iframeId);
    } catch (error) {
      this.markCommitFailure(job, error);
      throw error;
    } finally {
      job.completion.reject(new Error("Generation was interrupted"));
      await job.running;
    }
    return { jobId: job.id, iframeId: job.iframeId, data: persist && live ? data : null };
  }

  private markCommitFailure(job: Job, error: unknown) {
    if (!this.pendingTarget(job)) { this.generations.delete(job.iframeId); return; }
    const message = error instanceof Error ? error.message : String(error);
    this.generations.set(job.iframeId, { status: "error", code: "ERR_GENERATION_COMMIT", message: `Generation could not be recorded: ${message}` });
  }
}
