import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { waitForNativeReady } from "../agent/native-ready";

test("native launch waits for the private rendered-window acknowledgement and rejects failed launches", async () => {
  for (const [body, accepted] of [
    // Process exit can precede buffered pipe data; model a window that stays alive.
    ['writeSync(3,"re");writeSync(3,"ady\\n");await Bun.stdin.text();', true],
    ['writeSync(3,"spawned\\n");', false],
    ['process.exit(7);', false],
  ] as const) {
    const child = spawn(process.execPath, ["-e", `import {writeSync} from "node:fs";${body}`], { stdio: ["pipe", "ignore", "ignore", "pipe"] });
    const exited = once(child, "exit");
    let code: unknown;
    try {
      if (accepted) {
        await waitForNativeReady(child);
        expect(child.exitCode).toBeNull();
        expect(child.signalCode).toBeNull();
      } else await assert.rejects(waitForNativeReady(child), /readiness|before becoming ready/);
    } finally {
      child.stdin?.end();
      [code] = await exited;
    }
    expect(code).toBe(body.includes("exit(7)") ? 7 : 0);
  }
});

test("a readiness timeout leaves the new process alive so no drawing is discarded", async () => {
  const child = spawn(process.execPath, ["-e", "await Bun.sleep(10000)"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const exited = once(child, "exit");
  try {
    await assert.rejects(waitForNativeReady(child, 50), /previous drawing remains open/);
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});
