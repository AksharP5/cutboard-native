import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { EngineClient, RemoteError, type ConnectionOptions } from "./client.ts";

const manifestSchema = z.object({ commands: z.array(ToolSchema) });
const pngExportSchema = z.object({ format: z.literal("png"), mimeType: z.literal("image/png"), data: z.string(), path: z.string().optional() });

export async function serveMcp(options: ConnectionOptions) {
  let engine: EngineClient | undefined;
  let connecting: Promise<EngineClient> | undefined;
  const connect = () => {
    if (engine?.closed) {
      engine = undefined;
      connecting = undefined;
    }
    connecting ??= EngineClient.connect(options).then((client) => {
      engine = client;
      return client;
    }).catch((error: unknown) => {
      connecting = undefined;
      throw error;
    });
    return connecting;
  };

  const server = new Server({ name: "cutboard-native", version: "0.1.0" }, {
    capabilities: { tools: {} },
    instructions: "Control the same document shown in the native Cutboard window. Inspect get_scene and get_selection before editing. Use batch for atomic multi-step edits, undo to reverse one edit, and expectedRevision to reject edits based on stale state. Every tool comes from the document engine's command manifest. File paths refer to this computer.",
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const client = await connect();
    const { commands } = manifestSchema.parse(await client.call("commands"));
    return { tools: commands };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const client = await connect();
      const result = await client.call(request.params.name, request.params.arguments ?? {});
      const png = request.params.name === "export_file" || request.params.name === "embed_browser" ? pngExportSchema.safeParse(result) : undefined;
      if (png?.success) {
        const metadata = { format: png.data.format, mimeType: png.data.mimeType, path: png.data.path };
        return {
          content: [{ type: "image", data: png.data.data, mimeType: png.data.mimeType }, { type: "text", text: JSON.stringify(metadata) }],
          structuredContent: metadata,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result ?? null) }],
        structuredContent: typeof result === "object" && result !== null && !Array.isArray(result)
          ? result as Record<string, unknown>
          : { result: result ?? null },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof RemoteError ? `${error.code}: ${message}` : message }],
      };
    }
  });

  const transport = new StdioServerTransport();
  server.onclose = () => engine?.close();
  await server.connect(transport);
}
