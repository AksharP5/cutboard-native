/** Runs inside Chromium for `render-export.ts`: upstream's own exports. */
import { getFontString } from "@excalidraw/common";
import { exportScene, serializeSvg } from "@excalidraw/excalidraw/scene/export";

/** Reading a real blob takes seconds of the page's virtual time, sometimes all of it. */
class MemoryBlob {
  bytes: Uint8Array;
  constructor(parts: (MemoryBlob | Uint8Array | ArrayBuffer)[]) {
    const all = parts.map((part) => (part instanceof MemoryBlob ? part.bytes : new Uint8Array(part as ArrayBuffer)));
    this.bytes = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
    all.reduce((at, part) => (this.bytes.set(part, at), at + part.length), 0);
  }
  slice(from?: number, to?: number) { return new MemoryBlob([this.bytes.slice(from, to)]); }
  async arrayBuffer() { return this.bytes.slice().buffer; }
}
Reflect.set(globalThis, "Blob", MemoryBlob);
HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
  const [, data] = this.toDataURL(type, quality).split(",");
  callback(new MemoryBlob([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))]) as unknown as Blob);
};
const base64 = ({ bytes }: MemoryBlob) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

/** Loads an SVG as a picture and draws it on white, as a viewer would. */
const drawSvg = async (svg: string) => {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = "#ffffff";
  // Fonts with a unicode-range only start loading when the first picture needs them.
  for (const wait of [300, 0]) {
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return canvas.toDataURL("image/png").slice(22);
};

Date.now = () => 1;
Reflect.set(globalThis, "EXCALIDRAW_EXPORT_SOURCE", "https://excalidraw.com");
Reflect.set(globalThis, "run", async (cases: any[]) => {
  const out: unknown[] = [];
  for (const c of cases) {
    if (c.type === "picture") {
      out.push(await drawSvg(c.svg));
      continue;
    }
    for (const e of c.doc.elements) if (e.type === "text") await document.fonts.load(getFontString(e), e.text);
    await document.fonts.load("20px Helvetica", "a");
    const { frame, ...config } = c.config;
    const exported: any = await exportScene({
      type: c.type, data: c.doc,
      config: {
        ...config, environment: { loadFonts: async () => {} }, exportingFrame: c.doc.elements.find((e: any) => e.id === frame) ?? null,
        ...(c.type === "svg" ? { skipInliningFonts: true } : {}),
      },
    } as any);
    out.push(c.type === "svg" ? serializeSvg(exported) : base64(exported));
  }
  return out;
});
