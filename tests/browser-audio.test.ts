import { expect, test } from "bun:test";
import { z } from "zod";
import { available, withBrowser } from "./fixtures/browser/client";

const audioSchema = z.object({ muted: z.boolean(), playingAudio: z.boolean() }).strict();
const eventSchema = z.object({ event: z.literal("audio"), audio: audioSchema }).strict();

function localAudio() {
  const rate = 8000, samples = rate, data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write("data", 36);
  data.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) data.writeInt16LE(Math.round(Math.sin(index * 220 * 2 * Math.PI / rate) * 1000), 44 + index * 2);
  return data.toString("base64");
}

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await read();
    if (matches(value)) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Audio state did not arrive: ${JSON.stringify(await read())}`);
}

test.skipIf(!available)("native audio control is strict, idempotent and observable; a fresh helper always starts muted", async () => {
  await withBrowser(async host => {
    expect(host.ready.muted).toBe(true);
    expect(await host.call("audio")).toEqual({ muted: true, playingAudio: false });
    await host.call("load", { html: "<!doctype html><title>Empty audio-control fixture</title>", width: 320, height: 200, dpr: 1, generation: 1 });
    const events = () => host.events.filter(value => value.event === "audio").map(value => eventSchema.parse(value).audio);
    expect(events()).toEqual([]);
    expect(audioSchema.parse(await host.call("audio", { muted: false }))).toEqual({ muted: false, playingAudio: false });
    expect(events()).toEqual([{ muted: false, playingAudio: false }]);
    expect(await host.call("audio", { muted: false })).toEqual({ muted: false, playingAudio: false });
    expect(await host.call("audio")).toEqual({ muted: false, playingAudio: false });
    for (const muted of [null, 0, 1, "false", {}, []]) {
      await expect(host.call("audio", { muted })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    }
    await expect(host.call("audio", { muted: true, unexpected: true })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(await host.call("audio")).toEqual({ muted: false, playingAudio: false });
    expect(events()).toEqual([{ muted: false, playingAudio: false }]);
    expect(await host.call("audio", { muted: true })).toEqual({ muted: true, playingAudio: false });
    expect(events()).toEqual([{ muted: false, playingAudio: false }, { muted: true, playingAudio: false }]);
    // This helper has never loaded media. Leaving its empty view unmuted must
    // not make the next helper inherit that state.
    expect(await host.call("audio", { muted: false })).toEqual({ muted: false, playingAudio: false });
    expect(await host.finish()).toBe(0);
    expect(host.errors).toEqual([]);
  });
  await withBrowser(async host => {
    expect(host.ready.muted).toBe(true);
    expect(await host.call("audio")).toEqual({ muted: true, playingAudio: false });
    expect(host.events.filter(value => value.event === "audio")).toEqual([]);
    expect(await host.finish()).toBe(0);
    expect(host.errors).toEqual([]);
  });
}, 15_000);

test.skipIf(!available)("actual local audio reports native playing transitions while the entire helper stays muted", () => withBrowser(async host => {
  const state = async () => audioSchema.parse(await host.call("audio"));
  expect(await state()).toEqual({ muted: true, playingAudio: false });
  const html = `<!doctype html><style>body{margin:0}button{position:absolute;left:10px;top:10px;width:160px;height:50px}</style><button id="start">Start muted fixture</button><audio id="media" loop src="data:audio/wav;base64,${localAudio()}"></audio><script>start.onclick=async event=>{window.trusted=event.isTrusted;try{await media.play()}catch(error){window.failure=String(error)}}</script>`;
  await host.call("load", { html, width: 320, height: 200, dpr: 1, generation: 1 });
  expect((await state()).muted).toBe(true);
  try {
    await host.call("focus", { focused: true });
    await host.call("pointer", { phase: "down", x: 70, y: 35 });
    await host.call("pointer", { phase: "up", x: 70, y: 35 });
    expect(await host.call("evaluate", { script: "window.trusted" })).toBe(true);
    const playing = await waitFor(state, value => value.playingAudio);
    expect(playing.muted).toBe(true);
    expect(host.events.filter(value => value.event === "audio").map(value => eventSchema.parse(value).audio))
      .toContainEqual({ muted: true, playingAudio: true });
  } finally {
    await host.call("evaluate", { script: "media.pause();media.removeAttribute('src');media.load();null" });
  }
  expect(await waitFor(state, value => !value.playingAudio)).toEqual({ muted: true, playingAudio: false });
  const events = host.events.filter(value => value.event === "audio").map(value => eventSchema.parse(value).audio);
  expect(events.every(value => value.muted)).toBe(true);
  expect(events.at(-1)).toEqual({ muted: true, playingAudio: false });
  expect(host.errors).toEqual([]);
  expect(await host.finish()).toBe(0);
}), 15_000);
