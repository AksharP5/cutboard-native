import { watch } from "node:fs";

/** Watch atomic catalog publications without polling or overlapping scans. */
export async function watchCatalog(options: {
  directory: string;
  accepts: (filename: string) => boolean;
  fingerprint: () => Promise<string>;
  onChange: (revision: string) => void;
  onError: (error: Error) => void;
}) {
  let revision = "", initialized = false, closed = false, running = false, pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    running = true;
    try {
      do {
        pending = false;
        const next = await options.fingerprint();
        if (!closed && revision !== next) { revision = next; options.onChange(next); }
      } while (pending && !closed);
    } catch (error) { if (!closed) options.onError(error instanceof Error ? error : new Error(String(error))); }
    finally { running = false; }
  };
  const schedule = () => {
    if (!initialized || closed || running || timer) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, 25);
  };
  const watcher = watch(options.directory, (_event, filename) => {
    if (filename !== null && !options.accepts(filename.toString())) return;
    pending = true;
    schedule();
  });
  watcher.on("error", error => { if (!closed) options.onError(error); });
  const close = () => { closed = true; if (timer) clearTimeout(timer); watcher.close(); };
  try { revision = await options.fingerprint(); initialized = true; if (pending) schedule(); }
  catch (error) { close(); throw error; }
  return { revision, close };
}
