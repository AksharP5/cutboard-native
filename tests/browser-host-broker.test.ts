import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { BrowserHostBroker, type BrowserHostRequest } from "../engine/browser-host";

function fixture(timeoutMs = 1000) {
  const broker = new BrowserHostBroker({ timeoutMs });
  const sent: BrowserHostRequest[] = [];
  const detach = broker.attach("native", request => { sent.push(request); });
  return { broker, sent, detach };
}
const inspect = { id: "embed", operation: "inspect" };

test("one native host receives validated fixed operations and returns its actual result", async () => {
  const { broker, sent } = fixture();
  try {
    expect(() => broker.attach("other", () => {})).toThrow("already attached");
    const pending = broker.request({ id: "embed", operation: "pointer", input: { phase: "down", x: 1.5, y: -2, button: "left", ctrl: true } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ event: "browser-request", method: "pointer", params: { id: "embed", phase: "down", x: 1.5, y: -2, button: "left", ctrl: true } });
    expect(() => broker.complete("other", { requestId: sent[0]!.requestId, result: "forged" })).toThrow("Only the attached");
    const result = { handled: true, browser: { count: 3 } };
    broker.complete("native", { requestId: sent[0]!.requestId, result });
    expect(await pending).toBe(result);
    expect(() => broker.complete("native", { requestId: sent[0]!.requestId, result: "duplicate" })).toThrow("Unknown or expired");
  } finally { broker.close(); }
});

test("native errors propagate, while malformed and foreign replies cannot consume pending requests", async () => {
  const { broker, sent } = fixture();
  try {
    const pending = broker.request(inspect);
    const requestId = sent[0]!.requestId;
    expect(() => broker.complete("native", { requestId: "invalid", result: null })).toThrow();
    expect(() => broker.complete("native", { requestId: randomUUID(), result: null })).toThrow("Unknown or expired");
    expect(() => broker.complete("native", { requestId })).toThrow("exactly one");
    expect(() => broker.complete("native", { requestId, result: null, error: { code: "BAD", message: "bad" } })).toThrow("exactly one");
    broker.complete("native", { requestId, error: { code: "NOT_READY", message: "The page has not committed yet" } });
    await expect(pending).rejects.toMatchObject({ code: "NOT_READY", message: "The page has not committed yet" });
    const next = broker.request({ id: "embed", operation: "screenshot", input: {} });
    broker.complete("native", { requestId: sent[1]!.requestId, result: null });
    expect(await next).toBeNull();
  } finally { broker.close(); }
});

test("operation-specific schemas reject injection, invalid coordinates and text-commit modifiers before dispatch", async () => {
  const { broker, sent } = fixture();
  try {
    for (const request of [
      { id: "embed", operation: "evaluate", input: { script: "alert(1)" } },
      { id: "embed", operation: "pointer", input: { phase: "down", x: NaN, y: 0 } },
      { id: "embed", operation: "pointer", input: { phase: "down", x: 1, y: 2, button: 0 } },
      { id: "embed", operation: "pointer", input: { phase: "up", x: 1, y: 2, clickCount: 4 } },
      { id: "embed", operation: "pointer", input: { phase: "down", x: 1, y: 2, id: "other" } },
      { id: "embed", operation: "key", input: { phase: "down", key: "Unidentified", text: "hello", ctrl: true } },
      { id: "embed", operation: "key", input: { phase: "down", key: "a", script: "alert(1)" } },
      { id: "embed", operation: "scroll", input: { x: 1, y: 2, deltaY: Infinity } },
      { id: "embed", operation: "screenshot", input: { path: "/tmp/unrequested-output" } },
      { id: "embed", operation: "inspect", input: null },
      { id: "embed", operation: "inspect", input: { script: "arbitrary" } },
      { id: "embed", operation: "restart", input: { force: true } },
      { id: "embed", operation: "ime", input: { action: "preedit", text: "😀", cursor: 1 } },
      { id: "embed", operation: "ime", input: { action: "preedit", text: "a", cursor: 2 } },
      { id: "embed", operation: "ime", input: { action: "preedit", text: "a", cursor: -1 } },
      { id: "embed", operation: "ime", input: { action: "preedit", text: "a", cursor: 0.5 } },
      { id: "embed", operation: "ime", input: { action: "commit", text: "\ud800" } },
      { id: "embed", operation: "ime", input: { action: "delete", offset: 0, count: -1 } },
      { id: "embed", operation: "ime", input: { action: "cancel", text: "unexpected" } },
    ]) await expect(broker.request(request)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    for (const request of [
      { id: "embed", operation: "key", input: { phase: "down", key: "Unidentified", text: "日本語" } },
      { id: "embed", operation: "key", input: { phase: "up", key: "ArrowLeft", shift: true } },
      { id: "embed", operation: "scroll", input: { x: -1.25, y: 2.5, deltaX: 4, deltaY: -80, meta: false } },
      { id: "embed", operation: "ime", input: { action: "preedit", text: "日本😀", cursor: 4 } },
      { id: "embed", operation: "ime", input: { action: "commit", text: "日本語😀" } },
      { id: "embed", operation: "ime", input: { action: "cancel" } },
      { id: "embed", operation: "ime", input: { action: "unmark" } },
      { id: "embed", operation: "ime", input: { action: "delete", offset: -2, count: 2 } },
      { id: "embed", operation: "restart", input: {} },
    ]) {
      const pending = broker.request(request);
      const sentRequest = sent.at(-1)!;
      expect(sentRequest).toMatchObject({ method: request.operation, params: { id: request.id, ...request.input } });
      broker.complete("native", { requestId: sentRequest.requestId, result: { handled: true } });
      await expect(pending).resolves.toEqual({ handled: true });
    }
  } finally { broker.close(); }
});

test("disconnect rejects dispatched work without replay and stale detach cannot remove a replacement host", async () => {
  const { broker, sent, detach } = fixture();
  const pending = broker.request({ id: "embed", operation: "restart" });
  detach();
  await expect(pending).rejects.toMatchObject({ code: "BROWSER_DISCONNECTED" });
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
  const replacement: BrowserHostRequest[] = [];
  broker.attach("native", request => { replacement.push(request); });
  detach();
  expect(replacement).toEqual([]);
  expect(sent).toHaveLength(1);
  const next = broker.request(inspect);
  expect(replacement).toHaveLength(1);
  expect(replacement[0]).toMatchObject({ method: "inspect" });
  broker.complete("native", { requestId: replacement[0]!.requestId, result: { mountedIds: ["embed"] } });
  await expect(next).resolves.toEqual({ mountedIds: ["embed"] });
  const closing = broker.request(inspect);
  broker.close();
  await expect(closing).rejects.toMatchObject({ code: "BROWSER_DISCONNECTED" });
  expect(() => broker.attach("another", () => {})).toThrow("closed");
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
});

test("cancellation removes only related pending requests and never replays a dispatched mutation", async () => {
  const { broker, sent } = fixture();
  try {
    const alreadyAborted = AbortSignal.abort();
    await expect(broker.request(inspect, alreadyAborted)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(sent).toEqual([]);
    const controller = new AbortController();
    const first = broker.request({ id: "embed", operation: "key", input: { phase: "down", key: "a" } }, controller.signal).catch(error => error);
    const second = broker.request(inspect, controller.signal).catch(error => error);
    const unrelated = broker.request(inspect);
    controller.abort();
    for (const result of await Promise.all([first, second])) expect(result).toMatchObject({ code: "CANCELLED", message: expect.stringContaining("outcome is unknown") });
    expect(sent).toHaveLength(3);
    expect(() => broker.complete("native", { requestId: sent[0]!.requestId, result: {} })).toThrow("Unknown or expired");
    broker.complete("native", { requestId: sent[2]!.requestId, result: "unrelated" });
    expect(await unrelated).toBe("unrelated");
  } finally { broker.close(); }
});

test("32 pending requests impose backpressure and completing one releases exactly one slot", async () => {
  const { broker, sent } = fixture();
  const pending = Array.from({ length: 29 }, () => broker.request(inspect).catch(error => error));
  pending.push(broker.requestAudio({ muted: false }).catch(error => error));
  pending.push(broker.requestDownload({ action: "list" }).catch(error => error));
  pending.push(broker.requestDialog({ action: "list" }).catch(error => error));
  expect(sent.at(-1)).toMatchObject({ method: "dialog_list", params: {} });
  await expect(broker.requestDownload({ action: "cancel", downloadId: "one" })).rejects.toMatchObject({ code: "BUSY" });
  expect(sent).toHaveLength(32);
  broker.complete("native", { requestId: sent[0]!.requestId, result: "first" });
  const extra = broker.request(inspect).catch(error => error);
  expect(sent).toHaveLength(33);
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BUSY" });
  broker.close();
  const results = await Promise.all([...pending, extra]);
  expect(results[0]).toBe("first");
  expect(results.slice(1).every(result => result instanceof Error && "code" in result && result.code === "BROWSER_DISCONNECTED")).toBe(true);
});

test("dialog requests validate per action and preserve Unicode text without adding an iframe identity", async () => {
  const { broker, sent } = fixture();
  const dialogId = randomUUID();
  try {
    for (const input of [
      { action: "list", accept: true }, { action: "respond", dialogId },
      { action: "respond", dialogId: "not-a-uuid", accept: true },
      { action: "respond", dialogId, accept: "true" },
      ...["null\0text", "\ud800", "😀".repeat(16_385)].map(text => ({ action: "respond", dialogId, accept: true, text })),
    ]) await expect(broker.requestDialog(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    for (const input of [
      { action: "list" },
      { action: "respond", dialogId, accept: false },
      { action: "respond", dialogId, accept: true, text: "" },
      { action: "respond", dialogId, accept: true, text: "😀".repeat(16_384) },
    ]) {
      const pending = broker.requestDialog({ ...input, expectedRevision: 3 });
      const request = sent.at(-1)!;
      const { action, ...params } = input;
      expect(request).toMatchObject({ method: `dialog_${action}`, params });
      expect(request.params).toEqual(params);
      const result = action === "list" ? { dialogs: [] } : { responded: true, dialogId };
      broker.complete("native", { requestId: request.requestId, result });
      expect(await pending).toEqual(result);
      expect(() => broker.complete("native", { requestId: request.requestId, result })).toThrow("Unknown or expired");
    }
  } finally { broker.close(); }
});

test("modal, popup and file chooser controls retain four bounded slots when ordinary browser acknowledgements are saturated", async () => {
  const { broker, sent, detach } = fixture();
  const pending = Array.from({ length: 32 }, () => broker.request({ id: "embed", operation: "key", input: { phase: "down", key: "Enter" } }).catch(error => error));
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BUSY" });
  await expect(broker.request({ popupId: randomUUID(), operation: "screenshot" })).rejects.toMatchObject({ code: "BUSY" });
  pending.push(broker.requestFileChooser({ action: "list" }).catch(error => error));
  pending.push(broker.requestFileChooser({ action: "select", chooserId: randomUUID(), paths: ["/tmp/owned-fixture"] }).catch(error => error));
  pending.push(broker.requestPopup({ action: "close", popupId: randomUUID() }).catch(error => error));
  pending.push(broker.requestFileChooser({ action: "cancel", chooserId: randomUUID() }).catch(error => error));
  expect(sent).toHaveLength(36);
  expect(sent.slice(32).map(request => request.method)).toEqual(["file_chooser_list", "file_chooser_select", "popup_close", "file_chooser_cancel"]);
  await expect(broker.requestDialog({ action: "list" })).rejects.toMatchObject({ code: "BUSY" });
  await expect(broker.requestDialog({ action: "respond", dialogId: randomUUID(), accept: true })).rejects.toMatchObject({ code: "BUSY" });
  for (const request of [{ action: "list" }, { action: "select", popupId: null }, { action: "close", popupId: randomUUID() }]) {
    await expect(broker.requestPopup(request)).rejects.toMatchObject({ code: "BUSY" });
  }
  for (const request of [{ action: "list" }, { action: "select", chooserId: randomUUID(), paths: ["/tmp/owned-fixture"] }, { action: "cancel", chooserId: randomUUID() }]) {
    await expect(broker.requestFileChooser(request)).rejects.toMatchObject({ code: "BUSY" });
  }
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BUSY" });
  detach();
  expect((await Promise.all(pending)).every(result => result instanceof Error && "code" in result && result.code === "BROWSER_DISCONNECTED")).toBe(true);
  const replacement: BrowserHostRequest[] = [];
  broker.attach("replacement", request => replacement.push(request));
  expect(replacement).toEqual([]);
  const fresh = broker.requestDialog({ action: "list" });
  expect(replacement).toHaveLength(1);
  broker.complete("replacement", { requestId: replacement[0]!.requestId, result: { dialogs: [] } });
  expect(await fresh).toEqual({ dialogs: [] });
  broker.close();
});

test("file chooser schemas validate each action and preserve literal paths without adding a page identity", async () => {
  const { broker, sent } = fixture();
  const chooserId = randomUUID();
  try {
    for (const input of [
      { action: "list", chooserId }, { action: "list", paths: [] }, { action: "select", chooserId },
      { action: "select", chooserId: "not-a-uuid", paths: ["/tmp/owned"] },
      { action: "select", chooserId, paths: [] }, { action: "select", chooserId, paths: Array<string>(1001).fill("/tmp/owned") },
      ...["", "relative", "/tmp/null\0path", "/tmp/\ud800"].map(path => ({ action: "select", chooserId, paths: [path] })),
      { action: "cancel" }, { action: "cancel", chooserId, paths: ["/tmp/owned"] },
      { action: "cancel", chooserId, popupId: randomUUID() },
    ]) await expect(broker.requestFileChooser(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    for (const input of [
      { action: "list" },
      { action: "select", chooserId, paths: ["/tmp/literal%20 space😀#?.txt"] },
      { action: "select", chooserId, paths: Array<string>(1000).fill("/tmp/owned") },
      { action: "cancel", chooserId },
    ] as const) {
      const pending = broker.requestFileChooser({ ...input, expectedRevision: 3 });
      const request = sent.at(-1)!;
      const { action, ...params } = input;
      expect(request.method).toBe(`file_chooser_${action}`);
      expect(request.params).toEqual(params);
      const result = action === "list" ? { choosers: [], lastNotice: null }
        : action === "select" ? { submitted: true, chooserId } : { cancelled: true, chooserId };
      broker.complete("native", { requestId: request.requestId, result });
      expect(await pending).toEqual(result);
    }
  } finally { broker.close(); }
});

test("option menus validate per action and share bounded modal capacity without adding a page identity", async () => {
  const { broker, sent, detach } = fixture();
  const menuId = randomUUID();
  try {
    for (const input of [
      { action: "list", menuId }, { action: "list", index: 0 }, { action: "select", menuId },
      { action: "select", index: 0 }, { action: "select", menuId: "invalid", index: 0 },
      ...[-1, 0.5, Infinity, "0"].map(index => ({ action: "select", menuId, index })),
      { action: "cancel" }, { action: "cancel", menuId, index: 0 }, { action: "cancel", menuId, popupId: randomUUID() },
    ]) await expect(broker.requestOptionMenu(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    const ordinary = Array.from({ length: 32 }, () => broker.request(inspect).catch((error: unknown) => error));
    const controls = [
      broker.requestOptionMenu({ action: "list", expectedRevision: 9 }).catch((error: unknown) => error),
      broker.requestOptionMenu({ action: "select", menuId, index: 0 }).catch((error: unknown) => error),
      broker.requestOptionMenu({ action: "cancel", menuId }).catch((error: unknown) => error),
      broker.requestDialog({ action: "list" }).catch((error: unknown) => error),
    ];
    expect(sent.slice(32).map(({ method, params }) => ({ method, params }))).toEqual([
      { method: "option_menu_list", params: {} }, { method: "option_menu_select", params: { menuId, index: 0 } },
      { method: "option_menu_cancel", params: { menuId } }, { method: "dialog_list", params: {} },
    ]);
    await expect(broker.requestOptionMenu({ action: "list" })).rejects.toMatchObject({ code: "BUSY" });
    await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BUSY" });
    detach();
    expect((await Promise.all([...ordinary, ...controls])).every(value => value instanceof Error && "code" in value && value.code === "BROWSER_DISCONNECTED")).toBe(true);
  } finally { broker.close(); }
});

test("color previews validate exact native RGBA and leave reserved capacity for terminal controls", async () => {
  const { broker, sent, detach } = fixture();
  const chooserId = randomUUID(), rgba = [0.12345678901234566, 1, 0, 0.3333333333333333];
  try {
    for (const input of [
      { action: "list", chooserId }, { action: "list", rgba }, { action: "set", chooserId }, { action: "set", rgba },
      { action: "set", chooserId: "invalid", rgba },
      ...[[], [0, 0, 0], [0, 0, 0, 1, 1], [-0.1, 0, 0, 1], [0, 1.1, 0, 1], [NaN, 0, 0, 1], [0, 0, 0, Infinity], [true, 0, 0, 1], [0, 0, 0, "1"]]
        .map(rgba => ({ action: "set", chooserId, rgba })),
      { action: "finish" }, { action: "finish", chooserId, rgba: null }, { action: "cancel", chooserId, rgba },
      { action: "cancel", chooserId, popupId: randomUUID() },
    ]) await expect(broker.requestColorChooser(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    const ordinary = Array.from({ length: 31 }, () => broker.request(inspect).catch((error: unknown) => error));
    ordinary.push(broker.requestColorChooser({ action: "set", chooserId, rgba }).catch((error: unknown) => error));
    expect(sent.at(-1)).toMatchObject({ method: "color_chooser_set", params: { chooserId, rgba } });
    await expect(broker.requestColorChooser({ action: "set", chooserId, rgba })).rejects.toMatchObject({ code: "BUSY" });
    const controls = [
      broker.requestColorChooser({ action: "list" }).catch((error: unknown) => error),
      broker.requestColorChooser({ action: "finish", chooserId, expectedRevision: 3 }).catch((error: unknown) => error),
      broker.requestColorChooser({ action: "cancel", chooserId }).catch((error: unknown) => error),
      broker.requestDialog({ action: "list" }).catch((error: unknown) => error),
    ];
    expect(sent.slice(32).map(({ method, params }) => ({ method, params }))).toEqual([
      { method: "color_chooser_list", params: {} }, { method: "color_chooser_finish", params: { chooserId } },
      { method: "color_chooser_cancel", params: { chooserId } }, { method: "dialog_list", params: {} },
    ]);
    await expect(broker.requestColorChooser({ action: "finish", chooserId, rgba })).rejects.toMatchObject({ code: "BUSY" });
    await expect(broker.requestColorChooser({ action: "set", chooserId, rgba })).rejects.toMatchObject({ code: "BUSY" });
    detach();
    expect((await Promise.all([...ordinary, ...controls])).every(value => value instanceof Error && "code" in value && value.code === "BROWSER_DISCONNECTED")).toBe(true);
  } finally { broker.close(); }
});

test("popup targets reuse browser input validation and global controls carry only their actual child identity", async () => {
  const { broker, sent } = fixture();
  const popupId = randomUUID();
  try {
    for (const input of [
      { operation: "inspect" }, { id: "embed", popupId, operation: "inspect" },
      { popupId: null, operation: "inspect" }, { popupId: "not-a-uuid", operation: "inspect" },
      { popupId, operation: "fullscreen", input: { enabled: true } }, { popupId, operation: "restart" },
      { popupId, operation: "key", input: { phase: "down", x: 1, y: 2 } },
      { popupId, operation: "pointer", input: { phase: "down", x: 1, y: 2, target: {} } },
    ]) await expect(broker.request(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    for (const input of [
      { action: "list", popupId }, { action: "select" }, { action: "close" },
      { action: "close", popupId: null }, { action: "select", popupId: "invalid" },
      { action: "close", popupId, force: true },
    ]) await expect(broker.requestPopup(input)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(sent).toEqual([]);
    for (const [operation, input, method] of [
      ["pointer", { phase: "down", x: 2.5, y: 6, button: "left" }, "pointer"],
      ["key", { phase: "down", key: "Enter" }, "key"],
      ["scroll", { x: 2, y: 6, deltaY: 20 }, "scroll"],
      ["ime", { action: "preedit", text: "😀", cursor: 2 }, "ime"],
      ["inspect", {}, "popup_inspect"], ["screenshot", {}, "popup_screenshot"],
    ] as const) {
      const pending = broker.request({ popupId, operation, input });
      const request = sent.at(-1)!;
      expect(request).toMatchObject({ method, params: { popupId, ...input } });
      expect(request.params).toEqual({ popupId, ...input });
      broker.complete("native", { requestId: request.requestId, result: { handled: true } });
      expect(await pending).toEqual({ handled: true });
    }
    for (const input of [{ action: "list" }, { action: "select", popupId }, { action: "select", popupId: null }, { action: "close", popupId }] as const) {
      const pending = broker.requestPopup({ ...input, expectedRevision: 4 });
      const request = sent.at(-1)!;
      const { action, ...params } = input;
      expect(request.method).toBe(`popup_${action}`);
      expect(request.params).toEqual(params);
      broker.complete("native", { requestId: request.requestId, result: {} });
      await pending;
    }
  } finally { broker.close(); }
});

test("timeout reports unknown outcome, rejects late replies and leaves the host available without retry", async () => {
  const { broker, sent } = fixture(20);
  try {
    const pending = broker.request({ id: "embed", operation: "key", input: { phase: "down", key: "a" } });
    await expect(pending).rejects.toMatchObject({ code: "BROWSER_TIMEOUT", message: expect.stringContaining("outcome is unknown") });
    expect(sent).toHaveLength(1);
    expect(() => broker.complete("native", { requestId: sent[0]!.requestId, result: {} })).toThrow("Unknown or expired");
    const next = broker.request(inspect);
    broker.complete("native", { requestId: sent[1]!.requestId, result: "new request" });
    expect(await next).toBe("new request");
    expect(sent).toHaveLength(2);
  } finally { broker.close(); }
});

test("transport failure disconnects the host and rejects all pending work without retry", async () => {
  const broker = new BrowserHostBroker();
  let sends = 0;
  broker.attach("native", () => { if (++sends === 2) throw new Error("socket closed"); });
  const first = broker.request(inspect).catch(error => error);
  const second = broker.request(inspect).catch(error => error);
  for (const result of await Promise.all([first, second])) {
    expect(result).toMatchObject({ code: "BROWSER_DISCONNECTED", message: expect.stringContaining("socket closed") });
  }
  expect(sends).toBe(2);
  await expect(broker.request(inspect)).rejects.toMatchObject({ code: "BROWSER_UNAVAILABLE" });
  broker.close();
});
