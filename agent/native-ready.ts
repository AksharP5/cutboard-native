import type { ChildProcess } from "node:child_process";
import { Readable } from "node:stream";

/** The private inherited pipe acknowledges a connected, rendered native window. */
export async function waitForNativeReady(child: ChildProcess, timeoutMs = 30_000) {
  const pipe = child.stdio[3];
  if (!(pipe instanceof Readable)) throw new Error("Native readiness pipe is unavailable.");
  try {
    await new Promise<void>((resolve, reject) => {
      let text = "";
      const finish = (error?: Error) => {
        clearTimeout(timer);
        pipe.off("data", data);
        pipe.off("end", ended);
        pipe.off("error", failed);
        child.off("exit", exited);
        if (error) reject(error);
        else resolve();
      };
      const data = (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (text === "ready\n") finish();
        else if (text.length > 64 || text.includes("\n")) finish(new Error("Invalid native readiness acknowledgement."));
      };
      const failed = (error: Error) => finish(error);
      const ended = () => finish(new Error("The native window closed before becoming ready."));
      const exited = (code: number | null) => finish(new Error(`The native window exited before becoming ready (${code ?? "signal"}).`));
      const timer = setTimeout(() => finish(new Error("The new window did not acknowledge readiness. The previous drawing remains open.")), timeoutMs);
      pipe.on("data", data);
      pipe.once("end", ended);
      pipe.once("error", failed);
      child.once("exit", exited);
    });
  } finally {
    pipe.destroy();
  }
}
