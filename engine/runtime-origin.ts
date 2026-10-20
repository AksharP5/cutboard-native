import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runtimeIdentity, runtimeIdentitySchema, sameRuntimeIdentity } from "./runtime-identity";

export const executionOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checkout"), root: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("release"), root: z.string().min(1), releaseId: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
export type ExecutionOrigin = z.infer<typeof executionOriginSchema>;

const descriptorSchema = z.object({
  version: z.literal(1),
  releaseId: z.string().regex(/^[a-f0-9]{64}$/),
  engineIdentity: runtimeIdentitySchema,
});

export function captureExecutionOrigin(directory: string, executable = process.execPath): ExecutionOrigin {
  const root = realpathSync(directory);
  let text: string;
  try { text = readFileSync(join(root, "cutboard-release.json"), "utf8"); }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return Object.freeze({ kind: "checkout", root });
  }
  const descriptor = descriptorSchema.parse(JSON.parse(text));
  if (basename(root) !== descriptor.releaseId || !sameRuntimeIdentity(descriptor.engineIdentity)) {
    throw new Error(`Invalid installed runtime at ${root}: release directory or engine identity differs from its manifest.`);
  }
  if (realpathSync(executable) !== realpathSync(join(root, "bin/bun"))) {
    throw new Error(`Use the bundled Bun executable at ${join(root, "bin/bun")} for this installed runtime.`);
  }
  return Object.freeze({ kind: "release", root, releaseId: descriptor.releaseId });
}

// The process keeps this origin even if its development checkout later changes.
export const executionOrigin = captureExecutionOrigin(fileURLToPath(new URL("../", import.meta.url)));

export function sameExecutionOrigin(value: ExecutionOrigin, expected = executionOrigin) {
  return value.kind === expected.kind && value.root === expected.root
    && (value.kind === "checkout" || expected.kind === "release" && value.releaseId === expected.releaseId);
}
