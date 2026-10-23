import { expect, spyOn, test } from "bun:test";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { EngineClient } from "../agent/client";
import { serveMcp } from "../agent/mcp";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function withMcp(run: (fixture: {
  input: PassThrough;
  engine: EngineClient;
  connected: ReturnType<typeof Promise.withResolvers<EngineClient>>;
  calls: ReturnType<typeof spyOn<EngineClient, "call">>;
  connections: ReturnType<typeof spyOn<typeof EngineClient, "connect">>;
  responses: JSONRPCMessage[];
  send: (message: JSONRPCMessage) => void;
}) => Promise<void>) {
  const input = new PassThrough(), output = new PassThrough();
  // An unconnected socket keeps this fixture entirely in memory.
  const engine: EngineClient = Reflect.construct(EngineClient, [new Socket(), "/dev/shm/cutboard-mock.sock"]);
  const connected = Promise.withResolvers<EngineClient>();
  const connections = spyOn(EngineClient, "connect").mockReturnValue(connected.promise);
  const calls = spyOn(engine, "call").mockResolvedValue({ revision: 0 });
  const responses: JSONRPCMessage[] = [];
  let buffer = "";
  output.on("data", chunk => {
    buffer += chunk.toString();
    let end: number;
    while ((end = buffer.indexOf("\n")) !== -1) {
      responses.push(JSONRPCMessageSchema.parse(JSON.parse(buffer.slice(0, end))));
      buffer = buffer.slice(end + 1);
    }
  });
  try {
    await serveMcp({ start: false }, input, output);
    await run({ input, engine, connected, calls, connections, responses,
      send: message => { input.write(`${JSON.stringify(message)}\n`); },
    });
  } finally {
    input.end();
    connected.resolve(engine);
    await settle();
    engine.close();
    input.destroy(); output.destroy();
    calls.mockRestore(); connections.mockRestore();
  }
}

test("MCP releases its document connection when stdin ends", () => withMcp(async ({ input, engine, connected, calls, responses, send }) => {
  connected.resolve(engine);
  send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_state" } });
  await settle();
  expect(calls).toHaveBeenCalledTimes(1);
  expect(responses).toHaveLength(1);
  input.end();
  await settle();
  expect(engine.closed).toBe(true);
}));

test("MCP closes a late connection without running edits after stdin ends", () => withMcp(async ({ input, engine, connected, calls, connections, send }) => {
  send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_elements", arguments: { elements: [] } } });
  await settle();
  expect(connections).toHaveBeenCalledTimes(1);
  input.end();
  await settle();
  connected.resolve(engine);
  await settle();
  expect(calls).not.toHaveBeenCalled();
  expect(engine.closed).toBe(true);
}));

const cancellationIds = [
  { requestId: 0, readId: "0" },
  { requestId: "", readId: 2 },
  { requestId: 1, readId: "1" },
  { requestId: "0", readId: 0 },
].map(ids => ({ ...ids, label: JSON.stringify(ids.requestId) }));

test.each(cancellationIds)("MCP skips cancelled edit $label waiting for connection while concurrent reads still complete", ({ requestId, readId }) => withMcp(async ({ engine, connected, calls, connections, responses, send }) => {
  send({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: "create_elements", arguments: { elements: [] } } });
  send({ jsonrpc: "2.0", id: readId, method: "tools/call", params: { name: "get_state" } });
  send({ jsonrpc: "2.0", id: "next-read", method: "tools/call", params: { name: "get_selection" } });
  await settle();
  expect(connections).toHaveBeenCalledTimes(1);
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } });
  await settle();
  connected.resolve(engine);
  await settle();
  expect(calls.mock.calls.map(([method]) => method)).toEqual(["get_state", "get_selection"]);
  expect(responses).toHaveLength(2);
  expect(responses).toMatchObject([
    { id: readId, result: { structuredContent: { revision: 0 } } },
    { id: "next-read", result: { structuredContent: { revision: 0 } } },
  ]);
  expect(engine.closed).toBe(false);

  // Reusing an ID after its handler settles must not inherit cancellation.
  send({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: "get_state" } });
  await settle();
  expect(calls.mock.calls.map(([method]) => method)).toEqual(["get_state", "get_selection", "get_state"]);
  expect(responses).toHaveLength(3);
  expect(responses[2]).toMatchObject({ id: requestId, result: { structuredContent: { revision: 0 } } });
  expect(connections).toHaveBeenCalledTimes(1);
}));

test.each(cancellationIds)("MCP skips edit $label cancelled before its handler starts", ({ requestId }) => withMcp(async ({ calls, connections, responses, send }) => {
  send({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: "create_elements", arguments: { elements: [] } } });
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } });
  await settle();
  expect(connections).not.toHaveBeenCalled();
  expect(calls).not.toHaveBeenCalled();
  expect(responses).toEqual([]);
}));
