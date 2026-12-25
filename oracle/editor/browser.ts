/**
 * What jsdom has not got: files on a disk, pictures, the clipboard of the system and the network. `replay.test.tsx`
 * puts these in the place of the browser's; the current step of the script says what they answer.
 */
import { deflateSync } from "node:zlib";

/** `data` is base64. With a `path` the browser knows where the file is and can save to it. */
export type TestFile = { name: string; type: string; data: string; path?: string; /** that many zeros after it */ padding?: number };

/** What the person and the system answer while a step runs. */
export type Answers = {
  files?: TestFile[];
  /** where to save; without it the dialog is cancelled */
  path?: string;
  /** whether to replace the drawing */
  confirm?: boolean;
  /** pictures on the web, by address */
  web?: Record<string, TestFile>;
  clipboardFails?: boolean;
  /** why a file can't be written */
  saveFails?: string;
};

/** `isOn` while a case with this world plays: others were recorded without a place for the styles panel. */
export const world: { answers: Answers; out: unknown[]; isOn: boolean } = { answers: {}, out: [], isOn: false };

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const chunk = (type: string, data: Uint8Array) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of out.subarray(4, 8 + data.length)) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
};

/** A grey picture. `shade` tells files of the same size apart. */
export const png = (width: number, height: number, shade = 128): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array()),
  ]);
};

const nameOf = (path: string) => path.split("/").at(-1)!;
const handleOf = (path: string) => ({ kind: "file", name: nameOf(path), path, getFile: async () => new File([], nameOf(path)) });

export const fileOf = ({ name, type, data, path, padding = 0 }: TestFile): File => {
  const file = new File([Buffer.from(data, "base64"), new Uint8Array(padding)], name, { type });
  return path ? Object.assign(file, { handle: handleOf(path) }) : file;
};

const RANDOM = new Set(["seed", "versionNonce", "updated", "created", "lastRetrieved"]);

/** Without what is random, or a clock. */
export const withoutRandom = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutRandom);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !RANDOM.has(key)).map(([key, item]) => [key, withoutRandom(item)]));
};

/** JSON as a value, so that it is compared without its order and spaces. */
export const readable = (content: string): unknown => {
  try {
    const value: unknown = JSON.parse(content);
    return value && typeof value === "object" ? withoutRandom(value) : content;
  } catch {
    return content;
  }
};

const aborted = () => Object.assign(new Error("cancelled"), { name: "AbortError" });

/** `browser-fs-access` */
export const fileSystem = {
  supported: true,
  fileOpen: async ({ multiple }: { multiple?: boolean }) => {
    world.out.push({ asked: "open" });
    const { files = [] } = world.answers;
    if (!files.length) throw aborted();
    return multiple ? files.map(fileOf) : fileOf(files[0]!);
  },
  fileSave: async (content: Blob | Promise<Blob>, options: { fileName: string }, handle: { path: string; name: string } | null) => {
    if (!handle) world.out.push({ asked: options.fileName });
    const path = handle?.path ?? world.answers.path;
    if (!path) {
      await content;
      throw aborted();
    }
    const blob = await content;
    if (world.answers.saveFails) throw new Error(world.answers.saveFails);
    const isText = !blob.type.startsWith("image/");
    world.out.push({ written: path, content: isText ? readable(await blob.text()) : blob.type });
    return handle ?? handleOf(path);
  },
};

/**
 * `normalizeFile` of upstream makes a new file of an opened drawing and loses its handle, which `loadFromJSON` then asks
 * for: a drawing is saved where it came from, as when it is dropped.
 */
export class FileWithHandle extends File {
  constructor(parts: BlobPart[], name: string, options?: FilePropertyBag) {
    super(parts, name, options);
    const [from] = parts as { handle?: unknown }[];
    if (parts.length === 1 && from?.handle) Object.assign(this, { handle: from.handle });
  }
}

const read = <T extends string | ArrayBuffer>(blob: Blob, how: "readAsText" | "readAsArrayBuffer") => new Promise<T>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(reader.result as T);
  reader.onerror = () => fail(reader.error);
  reader[how](blob);
});

/** Parts of the browser's classes that jsdom leaves out. */
export function completeClasses() {
  Object.assign(Blob.prototype, {
    text(this: Blob) { return read<string>(this, "readAsText"); },
    arrayBuffer(this: Blob) { return read<ArrayBuffer>(this, "readAsArrayBuffer"); },
  });
  const measure = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return world.isOn && this.dataset.viewportUiName === "stylesPanel" ? new DOMRect(0, 80, 216, 600) : measure.call(this);
  };
  // The canvas of jsdom gives a file that no one can read back.
  HTMLCanvasElement.prototype.toBlob = function (done) {
    done(new Blob([png(1, 1)], { type: "image/png" }));
  };
  Object.assign(DataTransferItem.prototype, {
    async getAsFileSystemHandle(this: DataTransferItem) { return (this.getAsFile() as { handle?: unknown } | null)?.handle ?? null; },
  });
}

const sizeOf = (url: string): { width: number; height: number } | null => {
  const [head, body] = url.split(/,(.*)/s) as [string, string];
  const bytes = head.endsWith(";base64") ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body));
  if (head.includes("svg")) {
    const svg = bytes.toString("utf8");
    const side = (name: string) => Number(new RegExp(`<svg[^>]*\\s${name}="([\\d.]+)`).exec(svg)?.[1]);
    return side("width") && side("height") ? { width: side("width"), height: side("height") } : null;
  }
  return bytes.length > 45 && bytes.toString("latin1", 1, 4) === "PNG" ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : null;
};

const urls = new Map<string, Blob>();

async function load(image: HTMLImageElement, url: string) {
  const blob = urls.get(url);
  const size = sizeOf(blob ? `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}` : url);
  if (!size) return image.onerror?.(new Event("error"));
  Object.defineProperty(image, "naturalWidth", { value: size.width });
  Object.defineProperty(image, "naturalHeight", { value: size.height });
  image.onload?.(new Event("load"));
}

/** jsdom never loads the source of an `Image`. */
export class LoadingImage extends window.Image {
  constructor() {
    super();
    // jsdom's constructor gives an element of its own class, so what this class defines is not on it.
    let source = "";
    Object.defineProperty(this, "src", {
      get: () => source,
      set: (url: string) => {
        source = url;
        void Promise.resolve().then(() => load(this, url));
      },
    });
  }
}
export const objectUrls = {
  createObjectURL: (blob: Blob) => {
    const url = `blob:${urls.size}`;
    urls.set(url, blob);
    return url;
  },
  revokeObjectURL: () => {},
};

/** `image-blob-reduce`: the size it would give, without the picture. */
export const reducer = {
  default: () => ({
    toBlob: async (file: File, { max }: { max: number }) => {
      const { width, height } = sizeOf(`data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`)!;
      const scale = max / Math.max(width, height);
      return new Blob([png(Math.round(width * scale), Math.round(height * scale))], { type: file.type });
    },
  }),
};

/** `navigator.clipboard` */
export const clipboard = {
  readText: async () => "",
  writeText: async (text: string) => {
    if (world.answers.clipboardFails) throw new Error("not allowed");
    world.out.push({ copied: text.startsWith("<svg") ? "<svg>" : readable(text) });
  },
  write: async ([item]: { data: Record<string, Blob | Promise<Blob>> }[]) => {
    for (const [type, content] of Object.entries(item!.data)) {
      await content;
      if (world.answers.clipboardFails) throw new Error("not allowed");
      world.out.push({ copied: type });
    }
  },
};

export const fetchPicture = async (url: string) => {
  const file = world.answers.web?.[url];
  if (!file) throw new TypeError("Failed to fetch");
  return { ok: true, status: 200, blob: async () => fileOf(file), headers: new Headers({ "Content-Type": file.type }) };
};
