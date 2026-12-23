/** Runs inside Chromium for `render-export.ts`: upstream's own exports. */
import { getFontString } from "@excalidraw/common";
import { exportScene, serializeSvg } from "@excalidraw/excalidraw/scene/export";

const base64 = async (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^.*?,/, ""));
    reader.readAsDataURL(blob);
  });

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
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png").slice(22);
};

// The original takes seconds of the page's virtual time, and so do blobs.
HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
  const [, data] = this.toDataURL(type, quality).split(",");
  callback(new Blob([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))], { type }));
};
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
    const isPlain = c.type === "png" && !config.embedScene;
    const exported: any = await exportScene({
      type: isPlain ? "canvas" : c.type, data: c.doc,
      config: {
        ...config, environment: { loadFonts: async () => {} }, exportingFrame: c.doc.elements.find((e: any) => e.id === frame) ?? null,
        ...(c.type === "svg" ? { skipInliningFonts: true } : {}),
      },
    } as any);
    out.push(c.type === "svg" ? serializeSvg(exported) : isPlain ? exported.toDataURL("image/png").slice(22) : await base64(exported));
  }
  return out;
});
