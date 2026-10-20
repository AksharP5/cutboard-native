import { expect, test } from "bun:test";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { projectRoot } from "../agent/client.ts";

const candidate = {
  title: "Fixture product", entity: "Fixture project", assetUrl: "https://fixture.example/logo.svg",
  sourcePageUrl: "https://fixture.example/brand", sourceKind: "official", rationale: "The official project identifies this mark.",
  svgColor: null, license: null, licenseUrl: null,
};
const captureSchema = z.object({ pid: z.number(), args: z.array(z.string()), directory: z.string(), files: z.array(z.string()), schema: z.unknown() });
const outcomeSchema = z.object({ result: z.array(z.unknown()).optional(), error: z.string().optional() });

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-research-test-"));
  const executable = join(directory, "codex-fixture"), capture = join(directory, "capture.json"), terminated = join(directory, "terminated");
  await writeFile(join(directory, "private-drawing.excalidraw"), "PRIVATE_DRAWING_CONTENT_CANARY");
  await writeFile(executable, `#!${process.execPath}
import { readdir, readFile, writeFile } from "node:fs/promises";
const args = process.argv.slice(2);
const argument = name => args[args.indexOf(name) + 1];
const directory = argument("--cd"), mode = process.env.CUTBOARD_TEST_MODE;
if (mode.startsWith("cancel")) process.on("SIGTERM", () => {
  void writeFile(process.env.CUTBOARD_TEST_TERMINATED, "SIGTERM").then(() => { if (mode === "cancel-cooperative") process.exit(0); });
});
await writeFile(process.env.CUTBOARD_TEST_CAPTURE, JSON.stringify({ pid: process.pid, args, directory, files: await readdir(directory), schema: JSON.parse(await readFile(argument("--output-schema"), "utf8")) }));
if (mode.startsWith("cancel")) await new Promise(() => { setInterval(() => {}, 1000); });
const failures = { auth: "Authentication token expired. Please run codex login.", offline: "Network unavailable: DNS resolution failed.", nonzero: "Research provider returned an unexpected failure." };
if (failures[mode]) { console.error(failures[mode]); process.exit(7); }
if (mode !== "missing") await writeFile(argument("--output-last-message"), mode === "malformed" ? "{" : JSON.stringify(mode === "invalid" ? { candidates: [{ title: "incomplete" }] } : { candidates: [${JSON.stringify(candidate)}] }));
`, { mode: 0o700 });
  const module = pathToFileURL(join(projectRoot, "engine/asset-search.ts")).href;
  const runner = `const {assetSearchSchema,researchAssets}=await import(${JSON.stringify(module)});
const controller=new AbortController();
process.on("SIGUSR1",()=>controller.abort(new Error("Asset search cancelled by fixture.")));
try { console.log(JSON.stringify({result:await researchAssets(assetSearchSchema.parse(JSON.parse(process.env.CUTBOARD_TEST_INPUT)),controller.signal)})); }
catch(error) { console.log(JSON.stringify({error:error instanceof Error?error.message:String(error)})); }`;
  const children: ReturnType<typeof Bun.spawn>[] = [];
  let captured: z.infer<typeof captureSchema> | undefined;
  return {
    directory, terminated,
    start(mode: string, input: Record<string, unknown> = { query: "Fixture product", kind: "logo", research: true }) {
      const child = Bun.spawn([process.execPath, "--eval", runner], {
        cwd: directory,
        env: { ...Object.fromEntries(Object.entries(Bun.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")), CODEX_BIN: executable, CUTBOARD_TEST_CAPTURE: capture, CUTBOARD_TEST_TERMINATED: terminated, CUTBOARD_TEST_MODE: mode, CUTBOARD_TEST_INPUT: JSON.stringify(input) },
        stdout: "pipe", stderr: "pipe",
      });
      children.push(child);
      return child;
    },
    async captured() {
      for (let attempt = 0; attempt < 200; attempt++) {
        const value = await readFile(capture, "utf8").catch(() => null);
        if (value) {
          captured = captureSchema.parse(JSON.parse(value)); return captured;
        }
        await Bun.sleep(10);
      }
      throw new Error("Controlled Codex process did not start.");
    },
    async close() {
      if (captured) {
        try { process.kill(captured.pid, "SIGKILL"); }
        catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH")) throw error; }
      }
      children.forEach(child => { if (child.exitCode === null) child.kill("SIGKILL"); });
      await Promise.all(children.map(child => child.exited));
      if (captured) await rm(captured.directory, { recursive: true, force: true });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function outcome(child: ReturnType<Awaited<ReturnType<typeof fixture>>["start"]>) {
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`Research runner exited ${code}: ${stderr}`);
  return outcomeSchema.parse(JSON.parse(stdout));
}

test("Codex research sends only the chosen request into an isolated read-only workspace", async () => {
  const run = await fixture();
  try {
    const child = run.start("success", {
      query: "QUERY_CANARY Fixture product", context: "EXPLICIT_CONTEXT_CANARY official software project", kind: "logo", research: true,
      jobId: "PRIVATE_JOB_CANARY", elements: [{ text: "PRIVATE_DRAWING_CONTENT_CANARY" }], filePath: join(run.directory, "private-drawing.excalidraw"),
    });
    const captured = await run.captured();
    const result = await outcome(child);
    expect(result.error).toBeUndefined();
    expect(result.result).toEqual([{ ...candidate, svgColor: undefined, license: undefined, licenseUrl: undefined }]);
    const args = captured.args.join("\n");
    expect(args).toContain("QUERY_CANARY"); expect(args).toContain("EXPLICIT_CONTEXT_CANARY");
    for (const secret of ["PRIVATE_DRAWING_CONTENT_CANARY", "PRIVATE_JOB_CANARY", "private-drawing.excalidraw", run.directory]) expect(args).not.toContain(secret);
    expect(captured.directory).not.toBe(run.directory);
    expect(captured.files).toEqual(["schema.json"]);
    expect(captured.schema).toMatchObject({ type: "object", required: ["candidates"] });
    for (const pair of [["--sandbox", "read-only"], ["--color", "never"], ["-c", "mcp_servers={}"], ["-c", "project_doc_max_bytes=0"], ["-c", "features.shell_tool=false"]]) {
      expect(args).toContain(pair.join("\n"));
    }
    for (const flag of ["--search", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check"]) expect(captured.args).toContain(flag);
    await expect(lstat(captured.directory)).rejects.toHaveProperty("code", "ENOENT");
  } finally { await run.close(); }
});

test("Codex authentication, offline, and process failures preserve the useful diagnostic", async () => {
  for (const [mode, message] of [["auth", "Authentication token expired"], ["offline", "DNS resolution failed"], ["nonzero", "unexpected failure"]] as const) {
    const run = await fixture();
    try {
      const child = run.start(mode); const captured = await run.captured(); const result = await outcome(child);
      expect(result.result).toBeUndefined(); expect(result.error).toContain(message);
      await expect(lstat(captured.directory)).rejects.toHaveProperty("code", "ENOENT");
    } finally { await run.close(); }
  }
});

test("malformed, incomplete, and missing Codex results never become asset candidates", async () => {
  for (const mode of ["malformed", "invalid", "missing"]) {
    const run = await fixture();
    try {
      const child = run.start(mode); const captured = await run.captured(); const result = await outcome(child);
      expect(result.result).toBeUndefined(); expect(result.error?.length).toBeGreaterThan(0);
      await expect(lstat(captured.directory)).rejects.toHaveProperty("code", "ENOENT");
    } finally { await run.close(); }
  }
});

test("cancelled Codex research reaps cooperative and SIGTERM-resistant children", async () => {
  for (const mode of ["cancel-cooperative", "cancel-resistant"]) {
    const run = await fixture();
    try {
      const child = run.start(mode); const captured = await run.captured();
      process.kill(child.pid, "SIGUSR1");
      const result = await Promise.race([outcome(child), Bun.sleep(3000).then(() => { throw new Error(`${mode} survived cancellation.`); })]);
      expect(result.error).toBe("Asset search cancelled by fixture."); expect(result.result).toBeUndefined();
      expect(await readFile(run.terminated, "utf8")).toBe("SIGTERM");
      expect(() => process.kill(captured.pid, 0)).toThrow();
      await expect(lstat(captured.directory)).rejects.toHaveProperty("code", "ENOENT");
    } finally { await run.close(); }
  }
}, 10_000);
