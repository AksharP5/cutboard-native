import { expect, test } from "bun:test";
import type { MagicGenerationData } from "@excalidraw/element/types";
import { GenerationController } from "../engine/generation";
import { prepareGenerationDisplay } from "../engine/embed-generation";
import {
  Scene, getSceneVersion, isIframeElement, newElement, newElementWith, newIframeElement, newMagicFrameElement,
  type ExcalidrawElement,
} from "../engine/upstream";

function fixture(options: { empty?: boolean; update?: (data: MagicGenerationData) => void } = {}) {
  const frame = { ...newMagicFrameElement({ x: 100, y: 100, width: 200, height: 100 }), id: "frame" };
  const shape = (id: string, x: number, patch = {}) => ({ ...newElement({ type: "rectangle", x, y: 120, width: 80, height: 30 }), id, ...patch });
  let scene = new Scene(options.empty ? [frame] : [shape("inside", 120, { frameId: "frame" }), shape("overlap", 295),
    shape("foreign", 120, { frameId: "another-frame" }), shape("deleted", 120, { isDeleted: true }),
    { ...newMagicFrameElement({ x: 120, y: 120, width: 30, height: 30 }), id: "nested-magic" }, frame], { skipValidation: true });
  const updates: { id: string; data: MagicGenerationData }[] = [], positions: { sceneX: number; sceneY: number; width: number; height: number }[] = [];
  let selected: string | null = null;
  const controller = new GenerationController({
    scene: () => scene,
    insertIframe: position => {
      positions.push(position);
      const element = newIframeElement({ type: "iframe", x: position.sceneX, y: position.sceneY,
        width: position.width, height: position.height, strokeColor: "transparent", backgroundColor: "transparent",
        customData: { foreign: { retained: "original" } } });
      scene.insertElement(element); return element;
    },
    updateGeneration: (id, data) => {
      options.update?.(data);
      const element = scene.getNonDeletedElement(id);
      if (!element || !isIframeElement(element)) throw new Error("Host target is missing");
      updates.push({ id, data: structuredClone(data) });
      scene.replaceAllElements(scene.getElementsIncludingDeleted().map(current => current.id === id
        ? newElementWith(element, { customData: { ...element.customData, generationData: data.status === "pending" ? undefined : structuredClone(data) } }) : current), { skipValidation: true });
    },
    selectIframe: id => { selected = id; },
  });
  const replace = (id: string, fields: Partial<Pick<ExcalidrawElement, "x" | "customData" | "isDeleted">>) => {
    scene.replaceAllElements(scene.getElementsIncludingDeleted().map(element => element.id === id ? newElementWith(element, fields) : element), { skipValidation: true });
  };
  return { controller, frame, positions, updates, replace, get scene() { return scene; },
    get selected() { return selected; }, replaceDocument(elements: ExcalidrawElement[]) { scene = new Scene(elements, { skipValidation: true }); } };
}

test("actual source begins immediately with its overlap selection, new iframe position and runtime-only pending shell", async () => {
  const host = fixture(), context = await host.controller.begin("frame", "agent");
  expect(context.frame.id).toBe("frame");
  expect(context.children.map(element => element.id)).toEqual(["inside", "overlap"]);
  expect(host.positions).toEqual([{ sceneX: 330, sceneY: 100, width: 200, height: 100 }]);
  expect(host.selected).toBe(context.iframe.id);
  expect(host.scene.getNonDeletedElement(context.iframe.id)).toEqual(context.iframe);
  expect(context.iframe.customData?.generationData).toBeUndefined();
  expect(host.controller.runtime.get(context.iframe.id)).toEqual({ status: "pending" });
  Reflect.set(context.children[0]!, "x", 9999);
  expect(host.scene.getNonDeletedElement("inside")?.x).toBe(120);

  const element = host.scene.getNonDeletedElement(context.iframe.id)!;
  const beforeVersion = getSceneVersion(host.scene.getElementsIncludingDeleted());
  const before = await prepareGenerationDisplay(element, "light", { generation: host.controller.runtime.get(element.id) });
  expect(host.controller.partial(context.jobId, "agent", "Model preamble")).toMatchObject({ changed: false, stream: null });
  const first = host.controller.partial(context.jobId, "agent", "Model preamble <!doctype html><html><body>First");
  expect(first).toMatchObject({ changed: true, stream: { sequence: 1, html: "<!doctype html><html><body>First" } });
  expect(host.controller.partial(context.jobId, "agent", "<!doctype html><html><body>First").changed).toBe(false);
  expect(host.controller.partial(context.jobId, "agent", "<html>").changed).toBe(false);
  const accepted = host.controller.stream(element.id);
  expect(() => host.controller.partial(context.jobId, "agent", "Different preamble <!DOCTYPE html><html><body>A longer rewritten prefix would corrupt the shell"))
    .toThrow(expect.objectContaining({ code: "GENERATION_STREAM_CHANGED" }));
  expect(host.controller.stream(element.id)).toEqual(accepted);
  expect(host.controller.partial(context.jobId, "agent", "<!doctype html><html><body>First and second").stream?.sequence).toBe(2);
  expect(getSceneVersion(host.scene.getElementsIncludingDeleted())).toBe(beforeVersion);
  expect(await prepareGenerationDisplay(element, "light", { generation: host.controller.runtime.get(element.id) })).toEqual(before);
  await host.controller.cancel(context.jobId, "agent");
});

test("source completion trims its document and updates the newest target while preserving concurrent geometry and unrelated customData", async () => {
  const host = fixture(), context = await host.controller.begin("frame", "agent");
  host.replace(context.iframe.id, { x: 500, customData: { foreign: { retained: "changed while generating" }, additional: [1, 2, 3] } });
  host.replace("inside", { customData: { independent: "other agent changed this element" } });
  const independent = structuredClone(host.scene.getNonDeletedElement("inside"));
  const outcome = await host.controller.finish(context.jobId, "agent", { html: "Preamble <!DOCTYPE html><html><body>Final</body></html> trailing text" });
  expect(outcome.data).toEqual({ status: "done", html: "<!DOCTYPE html><html><body>Final</body></html>" });
  expect(host.scene.getNonDeletedElement(context.iframe.id)).toMatchObject({ x: 500,
    customData: { foreign: { retained: "changed while generating" }, additional: [1, 2, 3], generationData: outcome.data } });
  expect(host.scene.getNonDeletedElement("inside")).toEqual(independent);
  expect(host.controller.stream(context.iframe.id)).toBeNull();
  await expect(host.controller.finish(context.jobId, "agent", { html: "Late overwrite" })).rejects.toMatchObject({ code: "GENERATION_STALE" });
  expect(host.scene.getNonDeletedElement(context.iframe.id)?.customData?.generationData).toEqual(outcome.data);
});

test("actual source handles empty frames, empty HTML and provider errors without an invented status-page algorithm", async () => {
  const empty = fixture({ empty: true });
  await expect(empty.controller.begin("frame", "agent")).rejects.toMatchObject({ code: "GENERATION_NOT_STARTED", message: "Cannot generate from an empty frame" });
  expect(empty.positions).toEqual([]);
  expect(empty.controller.list("agent")).toEqual([]);
  expect(empty.controller.runtime.size).toBe(0);
  await expect(empty.controller.begin("missing", "agent")).rejects.toMatchObject({ code: "INVALID_FRAME" });
  for (const result of [{ html: " \n" }, { error: new Error("Local provider unavailable") }]) {
    const host = fixture(), context = await host.controller.begin("frame", "agent");
    const outcome = await host.controller.finish(context.jobId, "agent", result);
    expect(outcome.data).toEqual({ status: "error", code: "ERR_OAI",
      message: "html" in result ? "Nothing genereated :(" : "Local provider unavailable" });
    expect(host.scene.getNonDeletedElement(context.iframe.id)?.customData?.generationData).toEqual(outcome.data);
  }
});

test("job ownership and finishing barriers keep concurrent generations independent and reject reentrant completion", async () => {
  const host = fixture(), first = await host.controller.begin("frame", "first"), second = await host.controller.begin("frame", "second");
  expect(first.iframe.id).not.toBe(second.iframe.id);
  expect(() => host.controller.partial(first.jobId, "second", "<html>Wrong owner")).toThrow(expect.objectContaining({ code: "BUSY" }));
  await expect(host.controller.finish(first.jobId, "second", { html: "Wrong owner" })).rejects.toMatchObject({ code: "BUSY" });
  await expect(host.controller.cancel(first.jobId, "second")).rejects.toMatchObject({ code: "BUSY" });
  const finishing = host.controller.finish(first.jobId, "first", { html: "<html>First result</html>" });
  await expect(host.controller.finish(first.jobId, "first", { html: "Reentrant overwrite" })).rejects.toMatchObject({ code: "GENERATION_STALE" });
  await expect(host.controller.cancel(first.jobId, "first")).rejects.toMatchObject({ code: "GENERATION_STALE" });
  expect((await finishing).data).toEqual({ status: "done", html: "<html>First result</html>" });
  expect(host.controller.runtime.get(second.iframe.id)).toEqual({ status: "pending" });
  await host.controller.releaseOwner("second");
  expect(host.scene.getNonDeletedElement(second.iframe.id)?.customData?.generationData).toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
  expect(host.scene.getNonDeletedElement(first.iframe.id)?.customData?.generationData).toEqual({ status: "done", html: "<html>First result</html>" });
});

test("cancel, deletion, override and document replacement settle source work and never revive or overwrite its target", async () => {
  for (const mode of ["cancel", "delete", "override", "replace"] as const) {
    const host = fixture(), context = await host.controller.begin("frame", "agent");
    host.controller.partial(context.jobId, "agent", "<html>Transient draft");
    if (mode === "cancel") await host.controller.cancel(context.jobId, "agent");
    if (mode === "delete") { host.replace(context.iframe.id, { isDeleted: true }); await host.controller.reconcile(); }
    if (mode === "override") {
      host.replace(context.iframe.id, { customData: { generationData: { status: "done", html: "Independent replacement" } } });
      await host.controller.reconcile();
    }
    if (mode === "replace") {
      host.replaceDocument([{ ...newIframeElement({ type: "iframe", x: 0, y: 0, width: 40, height: 30 }), id: context.iframe.id }]);
      await host.controller.reset();
    }
    const before = structuredClone(host.scene.getElementsIncludingDeleted()), writes = host.updates.length;
    await expect(host.controller.finish(context.jobId, "agent", { html: "Late provider success" })).rejects.toMatchObject({ code: "GENERATION_STALE" });
    expect(() => host.controller.partial(context.jobId, "agent", "<html>Late partial")).toThrow(expect.objectContaining({ code: "GENERATION_STALE" }));
    expect(host.scene.getElementsIncludingDeleted()).toEqual(before);
    expect(host.updates).toHaveLength(writes);
    expect(host.controller.stream(context.iframe.id)).toBeNull();
    if (mode === "delete" || mode === "replace") expect(host.controller.runtime.has(context.iframe.id)).toBe(false);
  }
});

test("explicit claim transfers a native-started job without exposing owner identities or letting its old disconnect cancel it", async () => {
  const host = fixture(), context = await host.controller.begin("frame", "native");
  expect(host.controller.list("agent")).toEqual([{ jobId: context.jobId, frameId: "frame", iframeId: context.iframe.id, owned: false }]);
  expect(host.controller.claim(context.jobId, "agent")).toEqual({ jobId: context.jobId, frameId: "frame", iframeId: context.iframe.id, owned: true });
  expect(host.controller.list("native")[0]?.owned).toBe(false);
  expect(host.controller.list("agent")[0]?.owned).toBe(true);
  await expect(host.controller.finish(context.jobId, "native", { html: "Former owner" })).rejects.toMatchObject({ code: "BUSY" });
  expect(await host.controller.releaseOwner("native")).toEqual([]);
  expect(host.controller.runtime.get(context.iframe.id)).toEqual({ status: "pending" });
  expect(host.controller.partial(context.jobId, "agent", "<html>Agent continuation").changed).toBe(true);
  const finished = await host.controller.finish(context.jobId, "agent", { html: "<html>Agent completion</html>" });
  expect(finished.data).toEqual({ status: "done", html: "<html>Agent completion</html>" });
  expect(host.controller.list("agent")).toEqual([]);
  expect(() => host.controller.claim(context.jobId, "native")).toThrow(expect.objectContaining({ code: "GENERATION_STALE" }));
});

test("a canonical target changed before finish and host mutation failures cannot become successful terminal results", async () => {
  const deleted = fixture(), context = await deleted.controller.begin("frame", "agent");
  deleted.replace(context.iframe.id, { isDeleted: true });
  const writes = deleted.updates.length;
  await expect(deleted.controller.finish(context.jobId, "agent", { html: "No resurrection" })).rejects.toMatchObject({ code: "GENERATION_STALE" });
  expect(deleted.updates).toHaveLength(writes);
  expect(deleted.controller.runtime.has(context.iframe.id)).toBe(false);

  const failure = new Error("Canonical mutation preflight failed");
  for (const operation of ["finish", "cancel"] as const) {
    const host = fixture({ update: data => { if (data.status !== "pending") throw failure; } });
    const failed = await host.controller.begin("frame", "agent");
    const before = structuredClone(host.scene.getElementsIncludingDeleted());
    const result = operation === "finish" ? host.controller.finish(failed.jobId, "agent", { html: "<html>Good HTML</html>" })
      : host.controller.cancel(failed.jobId, "agent");
    await expect(result).rejects.toBe(failure);
    expect(host.updates.map(update => update.data.status)).toEqual(["pending"]);
    expect(host.scene.getElementsIncludingDeleted()).toEqual(before);
    expect(host.controller.runtime.get(failed.iframe.id)).toEqual({ status: "error", code: "ERR_GENERATION_COMMIT", message: "Generation could not be recorded: Canonical mutation preflight failed" });
    const source = await prepareGenerationDisplay(host.scene.getNonDeletedElement(failed.iframe.id)!, "light", { generation: host.controller.runtime.get(failed.iframe.id) });
    expect(source?.resolution.content.html).toContain("Canonical mutation preflight failed");
    expect(host.controller.list("agent")).toEqual([]);
    await expect(host.controller.finish(failed.jobId, "agent", { html: "Retry" })).rejects.toMatchObject({ code: "GENERATION_STALE" });
  }
});

test("disconnect during source completion wins before its terminal continuation and cannot publish a late success", async () => {
  const host = fixture(), context = await host.controller.begin("frame", "agent");
  const finishing = host.controller.finish(context.jobId, "agent", { html: "<html>Resolved but not yet committed</html>" });
  const released = host.controller.releaseOwner("agent");
  await expect(finishing).rejects.toMatchObject({ code: "GENERATION_STALE" });
  await released;
  expect(host.updates.map(update => update.data.status)).toEqual(["pending", "error"]);
  expect(host.scene.getNonDeletedElement(context.iframe.id)?.customData?.generationData).toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
  expect(host.controller.list("agent")).toEqual([]);
});
