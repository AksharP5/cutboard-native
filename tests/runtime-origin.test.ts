import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { EngineClient } from "../agent/client";
import { runtimeIdentity } from "../engine/runtime-identity";
import { captureExecutionOrigin, executionOrigin, sameExecutionOrigin } from "../engine/runtime-origin";

test("runtime origin resolves the real checkout or an exact release with its bundled executable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-origin-"));
  const releaseId = "a".repeat(64), release = join(directory, releaseId), alias = join(directory, "alias");
  try {
    await mkdir(join(release, "bin"), { recursive: true });
    const executable = join(release, "bin/bun");
    await writeFile(executable, "bundled executable fixture");
    await symlink(release, alias);
    expect(captureExecutionOrigin(alias)).toEqual({ kind: "checkout", root: release });
    const manifest = { version: 1, releaseId, engineIdentity: runtimeIdentity };
    await writeFile(join(release, "cutboard-release.json"), JSON.stringify(manifest));
    const origin = captureExecutionOrigin(alias, executable);
    expect(origin).toEqual({ kind: "release", root: release, releaseId });
    expect(Object.isFrozen(origin)).toBe(true);
    expect(() => captureExecutionOrigin(release)).toThrow("Use the bundled Bun executable");
    for (const invalid of [
      { ...manifest, version: 2 },
      { ...manifest, releaseId: "b".repeat(64) },
      { ...manifest, engineIdentity: { ...runtimeIdentity, fingerprint: "0".repeat(64) } },
    ]) {
      await writeFile(join(release, "cutboard-release.json"), JSON.stringify(invalid));
      expect(() => captureExecutionOrigin(release, executable)).toThrow();
    }
    expect(sameExecutionOrigin({ kind: "checkout", root: release }, origin)).toBe(false);
    expect(sameExecutionOrigin({ ...origin, root: alias }, origin)).toBe(false);
    expect(sameExecutionOrigin({ kind: "release", root: release, releaseId: "b".repeat(64) }, origin)).toBe(false);
    expect(sameExecutionOrigin(origin, { ...origin })).toBe(true);
    expect(await readFile(executable, "utf8")).toBe("bundled executable fixture");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("matching engine content cannot attach through a different runtime origin or bypass document priority", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-origin-handshake-")), socket = join(directory, "engine.sock"), file = join(directory, "owned.excalidraw");
  let origin: unknown;
  const methods: string[] = [], connections = new Set<import("node:net").Socket>();
  const server = createServer(connection => {
    connections.add(connection); connection.on("close", () => connections.delete(connection));
    connection.setEncoding("utf8"); let buffer = "";
    connection.on("data", text => {
      buffer += text;
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const request = z.object({ id: z.number(), method: z.string() }).parse(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1);
        methods.push(request.method);
        connection.write(`${JSON.stringify({ id: request.id, result: { enginePid: 123, filePath: file, engineIdentity: runtimeIdentity, executionOrigin: origin } })}\n`);
      }
    });
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  try {
    for (origin of [undefined, { kind: "checkout", root: join(directory, "mutable-copy") }, { kind: "release", root: executionOrigin.root, releaseId: "a".repeat(64) }]) {
      await expect(EngineClient.connect({ socket, file, start: false })).rejects.toMatchObject({ code: "ENGINE_OUTDATED" });
    }
    await expect(EngineClient.connect({ socket, file: join(directory, "other.excalidraw"), start: false })).rejects.toThrow(`owns ${file}`);
    origin = executionOrigin;
    const client = await EngineClient.connect({ socket, file, start: false }); client.close();
    for (let attempt = 0; attempt < 50 && connections.size; attempt++) await Bun.sleep(5);
    expect(connections.size).toBe(0);
    expect(methods).toEqual(Array(5).fill("ping"));
  } finally {
    for (const connection of connections) connection.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
