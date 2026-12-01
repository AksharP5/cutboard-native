import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeCanvas } from "../engine/upstream";

// Decoder failures must stay in this child so a backend abort cannot kill the runner.
const script = String.raw`
import { DocumentStore } from './engine/document';
import { parseDocument } from './engine/files';
import { semanticDocumentHash } from './engine/history';
const input = JSON.parse(await Bun.stdin.text());
const height = 100 * input.height / input.width;
const store = new DocumentStore(parseDocument({ type:'excalidraw', elements:[{
  id:'image',type:'image',x:100,y:100,width:100,height,fileId:'pixels',status:'saved',scale:[1,1],
}], files:{pixels:{id:'pixels',created:1,mimeType:input.mimeType,dataURL:input.dataURL}} }));
try {
  await store.execute('select',{ids:['image']});
  await store.execute('ui.key',{key:'Enter'});
  const before = JSON.stringify({document:store.document,ui:store.ui,revision:store.revision,dirty:store.dirty});
  let failure;
  try { await store.execute('ui.pointer',{phase:'move',x:0,y:0}); }
  catch(error) { failure=String(error?.message ?? error); }
  if (input.invalid) {
    const unchanged = before === JSON.stringify({document:store.document,ui:store.ui,revision:store.revision,dirty:store.dirty});
    await store.execute('create_elements',{elements:[{id:'still-alive',type:'rectangle',x:300,y:100,width:40,height:40}]});
    console.log(JSON.stringify({failure,unchanged,continued:store.document.elements.some(element=>element.id==='still-alive')}));
  } else {
    if (failure) throw new Error(failure);
    const hash = semanticDocumentHash(store.document);
    const snapshot = await store.snapshot(), handle = snapshot.ui.handles.find(handle=>handle.kind==='se');
    if (!handle) throw new Error('No crop handle');
    await store.execute('ui.pointer',{phase:'down',x:handle.x+handle.width/2,y:handle.y+handle.height/2});
    await store.execute('ui.pointer',{phase:'move',x:150,y:100+height/2});
    await store.execute('ui.pointer',{phase:'up',x:150,y:100+height/2});
    const crop = store.document.elements.find(element=>element.id==='image').crop;
    const exported = await store.execute('export_file',{format:'png'});
    await store.execute('undo');
    console.log(JSON.stringify({crop,exported:exported.data.length>0,originalBytes:store.document.files.pixels.dataURL===input.dataURL,undo:semanticDocumentHash(store.document)===hash}));
  }
} finally {store.dispose();}
process.exit(0);
`;

async function run(input: { mimeType: string; dataURL: string; width: number; height: number; invalid?: boolean }): Promise<unknown> {
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  try {
    child.stdin.write(JSON.stringify(input)); child.stdin.end();
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    return JSON.parse(stdout);
  } finally { clearTimeout(timer); }
}

test("truncated crop sources reject atomically and leave the shared document usable", async () => {
  for (const length of [3, 0, 1, 2, 4]) {
    const dataURL = `data:image/png;base64,${Buffer.alloc(length, 1).toString("base64")}`;
    expect(await run({ mimeType: "image/png", dataURL, width: 200, height: 160, invalid: true })).toEqual({
      failure: "Image data is too short", unchanged: true, continued: true,
    });
  }
}, 20_000);

test("PNG, AVIF and both SVG URL forms crop with current dimensions and one-step undo", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160"><rect width="200" height="160" fill="red"/></svg>';
  const cases = [
    { mimeType: "image/png", dataURL: createNativeCanvas(200, 160).toDataURL("image/png"), width: 200, height: 160 },
    { mimeType: "image/avif", dataURL: `data:image/avif;base64,${Buffer.from(await Bun.file(new URL("./fixtures/crop.avif", import.meta.url)).arrayBuffer()).toString("base64")}`, width: 2, height: 2 },
    { mimeType: "image/svg+xml", dataURL: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, width: 200, height: 160 },
    { mimeType: "image/svg+xml", dataURL: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: 200, height: 160 },
  ];
  for (const input of cases) {
    expect(await run(input)).toEqual({ crop: {
      x: 0, y: 0, width: input.width / 2, height: input.height / 2, naturalWidth: input.width, naturalHeight: input.height,
    }, exported: true, originalBytes: true, undo: true });
  }
}, 20_000);
