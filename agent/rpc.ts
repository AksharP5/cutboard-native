import { createInterface } from "node:readline";
import { parseRequest, type Response } from "../engine/protocol.ts";
import { RemoteError, type EngineClient } from "./client.ts";

/** Keep gesture and text ownership on one connection until stdin closes. */
export async function serveRpc(client: EngineClient) {
  const pending = new Set<Promise<void>>();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    let request;
    try { request = parseRequest(JSON.parse(line)); }
    catch (error) {
      emit({ id: null, error: { code: "INVALID_REQUEST", message: error instanceof Error ? error.message : String(error) } });
      continue;
    }
    const { id, method, params } = request;
    let task: Promise<void>;
    task = client.call(method, params).then(
      result => emit({ id, result: result ?? null }),
      error => emit({ id, error: { code: error instanceof RemoteError ? String(error.code) : "CONNECTION_ERROR", message: error instanceof Error ? error.message : String(error) } }),
    ).finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
}

function emit(response: Response) {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}
