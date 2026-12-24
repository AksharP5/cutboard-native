/** Decodes files the way `new Image()` does. */
(globalThis as any).run = (files: string[]) => Promise.all(files.map(async (url) => {
  const image = new Image();
  image.src = url;
  await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error(`can't read ${url.slice(0, 40)}`)); });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1]!;
}));
