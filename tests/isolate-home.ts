import { afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import config from "../tsconfig.json";

// Engines started by tests write recovery journals, libraries and preferences under XDG homes.
// Point those at a throwaway directory so a test run never touches the contributor's own data.
const home = mkdtempSync(join(tmpdir(), "cutboard-test-home-"));
process.env.XDG_STATE_HOME = join(home, "state");
process.env.XDG_DATA_HOME = join(home, "data");
// Subprocess fixtures may run from a caller's directory. A release or other
// runtime under test uses its own config by passing an explicit CLI option.
const sources = join(home, "sources.json");
const baseUrl = fileURLToPath(new URL("../", import.meta.url));
writeFileSync(sources, JSON.stringify({ compilerOptions: { ...config.compilerOptions, baseUrl } }));
process.env.BUN_OPTIONS = [process.env.BUN_OPTIONS, `--tsconfig-override=${sources}`].filter(Boolean).join(" ");
afterAll(() => rmSync(home, { recursive: true, force: true }));
