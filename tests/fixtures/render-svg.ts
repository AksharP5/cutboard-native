/** Independent SVG image/compositing oracle. The canvas backend cannot decode embedded SVG images. */
export async function rasterizeSvg(svg: Buffer | string): Promise<Buffer> {
  const renderer = Bun.which("rsvg-convert");
  if (!renderer) throw new Error("SVG pixel verification requires rsvg-convert. Install the librsvg2-bin verification dependency.");
  const child = Bun.spawn([renderer], { stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  child.stdin.write(svg);
  child.stdin.end();
  const [status, bytes, error] = await Promise.all([
    child.exited, new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(),
  ]);
  if (status !== 0) throw new Error(`SVG rasterization failed (${status}): ${error.trim()}`);
  return Buffer.from(bytes);
}
