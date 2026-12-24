// Writes the commands of the first Cutboard with the schemas of what they take, which `app/service` must still accept.
import { commandSchemas } from "../../engine/protocol.ts";
import { resolve } from "node:path";
import { z } from "zod";

const commands = Object.entries(commandSchemas).filter(([name]) => name !== "ping" && name !== "subscribe" && !name.startsWith("ui.")).map(([name, schema]) => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return { name, schema: rest };
});
await Bun.write(resolve(import.meta.dir, "../../app/service/fixtures/commands.json"), `${JSON.stringify({ commands }, null, 1)}\n`);
console.log(`${commands.length} commands`);
