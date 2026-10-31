import type { layoutEmbeds } from "../engine/embed-layout";

type Plan = ReturnType<typeof layoutEmbeds>[number];
export type UpdatePlan = Omit<Plan, "resolution"> & { resolution?: Plan["resolution"] };
type Mounted = {
  container: HTMLDivElement;
  inner: HTMLDivElement;
  outer: HTMLDivElement;
  content: HTMLDivElement;
  iframe: HTMLIFrameElement;
  source: string;
  pending: HTMLDivElement;
  pendingMarkup: string | null;
  interactive: boolean;
  locked: boolean;
  stream: Plan["resolution"]["generationStream"];
  streamSequence: number;
  loaded: boolean;
};

const mounted = new Map<string, Mounted>();
const youtubeStates = new Map<string, number>();
const driveAutoplayed = new WeakSet<HTMLIFrameElement>();
let activeId: string | null = null;

function mount(plan: UpdatePlan): Mounted {
  const container = document.createElement("div");
  const inner = document.createElement("div");
  const outer = document.createElement("div");
  const content = document.createElement("div");
  const iframe = document.createElement("iframe");
  const pending = document.createElement("div");
  pending.className = "generation-overlay";
  container.className = "embed";
  container.dataset.id = plan.id;
  inner.className = "inner";
  outer.className = "outer";
  content.className = "content";
  iframe.className = "embedded-content";
  content.append(iframe); outer.append(content); inner.append(outer,pending); container.append(inner);
  document.body.append(container);
  const view: Mounted = { container, inner, outer, content, iframe, source: "", pending, pendingMarkup: null,
    interactive: plan.interactive !== false, locked: plan.locked, stream: undefined, streamSequence: 0, loaded: false };
  iframe.addEventListener("load", () => { view.loaded = true; view.streamSequence = 0; streamInto(view); });
  return view;
}

function streamInto(view: Mounted) {
  const stream = view.stream;
  if (!view.loaded || !stream || stream.sequence <= view.streamSequence || !view.iframe.contentWindow) return;
  view.iframe.contentWindow.postMessage({ type: "excalidraw:diagramToCode:partial", html: stream.html }, "*");
  view.streamSequence = stream.sequence;
}

function update(plans: UpdatePlan[], nextActiveId: string | null) {
  const retained = new Set(plans.map(plan => plan.id));
  for (const [id, view] of mounted) if (!retained.has(id)) {
    view.container.remove(); mounted.delete(id); youtubeStates.delete(id);
  }
  activeId = nextActiveId;
  for (const [index, plan] of plans.entries()) {
    let view = mounted.get(plan.id);
    if (!view && !plan.visible) continue;
    if (!view) {
      if (!plan.resolution) throw new Error(`New visible embed has no content: ${plan.id}`);
      view = mount(plan); mounted.set(plan.id, view);
    }
    const { container, inner, outer, content, iframe, pending } = view;
    view.interactive = plan.interactive !== false;
    view.locked = plan.locked;
    if (view.pendingMarkup !== plan.pendingMarkup) {
      // This markup is rendered from the pinned source status component, never document HTML.
      pending.innerHTML = plan.pendingMarkup ?? "";
      view.pendingMarkup = plan.pendingMarkup;
    }
    pending.hidden = !plan.pendingOverlay;
    if (plan.resolution) {
      const { attributes } = plan.resolution;
      iframe.title = attributes.title;
      iframe.setAttribute("sandbox", attributes.sandbox);
      iframe.setAttribute("allow", attributes.allow);
      iframe.allowFullscreen = attributes.allowFullScreen;
      iframe.referrerPolicy = attributes.referrerPolicy;
      iframe.setAttribute("scrolling", attributes.scrolling);
      const source = JSON.stringify(plan.resolution.content);
      if (source !== view.source) {
        view.loaded = false; view.streamSequence = 0;
        const body = plan.resolution.content;
        if (body.type === "document") {
          iframe.removeAttribute("src"); iframe.srcdoc = body.html;
        } else {
          iframe.removeAttribute("srcdoc"); iframe.src = body.link;
        }
        view.source = source;
        youtubeStates.delete(plan.id); driveAutoplayed.delete(iframe);
      }
      view.stream = plan.resolution.generationStream;
    }
    streamInto(view);
    container.style.transform = plan.visible ? `translate(${plan.x}px,${plan.y}px) scale(${plan.zoom})` : "none";
    container.style.display = plan.visible ? "block" : "none";
    container.style.opacity = String(plan.opacity);
    container.style.zIndex = String(index);
    container.style.setProperty("--radius", `${plan.cornerRadius}px`);
    inner.style.width = `${plan.visible ? plan.width : 0}px`;
    inner.style.height = `${plan.visible ? plan.height : 0}px`;
    inner.style.transform = plan.visible ? `rotate(${plan.angle}rad)` : "none";
    inner.style.pointerEvents = plan.id === activeId && !plan.locked && view.interactive ? "auto" : "none";
    outer.style.padding = `${plan.strokeWidth}px`;
    content.style.width = `${plan.viewportScale * 100}%`;
    content.style.height = `${plan.viewportScale * 100}%`;
    content.style.transform = `scale(${1 / plan.viewportScale})`;
  }
  const focused = document.activeElement;
  const active = activeId ? mounted.get(activeId) : undefined;
  if (focused instanceof HTMLIFrameElement && (!active || focused !== active.iframe || !active.interactive || active.locked)) {
    document.body.tabIndex = -1;
    document.body.focus({ preventScroll: true });
  }
  return { mountedIds: [...mounted.keys()], activeId };
}

function activate(id: string) {
  const view = mounted.get(id);
  const iframe = view?.interactive ? view.iframe : undefined;
  if (!iframe?.contentWindow) return false;
  if (iframe.src.includes("youtube")) {
    const state = youtubeStates.get(id);
    if (state === undefined) {
      youtubeStates.set(id, -1);
      iframe.contentWindow.postMessage(JSON.stringify({ event: "listening", id }), "*");
    }
    iframe.contentWindow.postMessage(JSON.stringify({ event: "command", func: state === 1 || state === 3 ? "pauseVideo" : "playVideo", args: "" }), "*");
  }
  if (iframe.src.includes("player.vimeo.com")) iframe.contentWindow.postMessage(JSON.stringify({ method: "paused" }), "*");
  if (iframe.src.startsWith("https://drive.google.com/file/d/") && !driveAutoplayed.has(iframe)) {
    driveAutoplayed.add(iframe);
    const url = new URL(iframe.src); url.searchParams.set("autoplay", "1");
    iframe.contentWindow.location.replace(url.toString());
  }
  return true;
}

function hit(x: number, y: number) {
  const element = document.elementFromPoint(x, y);
  return element instanceof HTMLIFrameElement ? element.closest<HTMLDivElement>(".embed")?.dataset.id ?? null : null;
}

function fullscreenId() {
  for (const [id, view] of mounted) if (view.iframe === document.fullscreenElement) return id;
  return null;
}

async function fullscreen(id: string, enabled: boolean) {
  if (enabled) {
    const view = mounted.get(id);
    if (!view || !view.interactive || view.locked || activeId !== id) {
      throw new DOMException("Fullscreen requires the active, interactive, unlocked iframe", "InvalidStateError");
    }
    if (document.fullscreenElement !== view.iframe) await view.iframe.requestFullscreen();
  } else if (document.fullscreenElement) {
    if (fullscreenId() !== id) throw new DOMException("Another iframe is fullscreen", "InvalidStateError");
    await document.exitFullscreen();
  }
  return { fullscreenId: fullscreenId() };
}

addEventListener("message", event => {
  if (event.origin !== "https://player.vimeo.com" && event.origin !== "https://www.youtube.com") return;
  let data: unknown;
  try { data = JSON.parse(event.data); } catch { return; }
  if (!data || typeof data !== "object") return;
  const view = [...mounted.entries()].find(([, view]) => view.iframe.contentWindow === event.source);
  if (!view) return;
  if (event.origin === "https://player.vimeo.com" && "method" in data && data.method === "paused" && "value" in data) {
    view[1].iframe.contentWindow?.postMessage(JSON.stringify({ method: data.value ? "play" : "pause", value: true }), "*");
  }
  if (event.origin === "https://www.youtube.com" && "event" in data && data.event === "infoDelivery" && "id" in data && data.id === view[0] && "info" in data && data.info && typeof data.info === "object" && "playerState" in data.info && typeof data.info.playerState === "number" && [-1, 0, 1, 2, 3, 5].includes(data.info.playerState)) {
    youtubeStates.set(view[0], data.info.playerState);
  }
});

declare global {
  interface Window {
    cutboardEmbeds: { update: typeof update; activate: typeof activate; hit: typeof hit; fullscreen: typeof fullscreen; fullscreenId: typeof fullscreenId };
  }
}
window.cutboardEmbeds = { update, activate, hit, fullscreen, fullscreenId };
