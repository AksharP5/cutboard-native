import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Engines started by tests write recovery journals, libraries and preferences under XDG homes.
// Point those at a throwaway directory so a test run never touches the contributor's own data.
const home = mkdtempSync(join(tmpdir(), "cutboard-test-home-"));
process.env.XDG_STATE_HOME = join(home, "state");
process.env.XDG_DATA_HOME = join(home, "data");
afterAll(() => rmSync(home, { recursive: true, force: true }));
