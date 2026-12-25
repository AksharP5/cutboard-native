/**
 * Says how far Excalidraw has moved since the commit pinned in `upstream/excalidraw`, and which changed files Cutboard
 * has ports of. Changes nothing.
 *
 *   bun scripts/upstream.ts
 */
import { resolve } from "node:path";
import { $ } from "bun";

const git = $.cwd(resolve(import.meta.dir, "../upstream/excalidraw"));
const PORTED = /^packages\/(common|element|fractional-indexing|history|laser-pointer|math|sloppy|utils)\/src\/|^packages\/excalidraw\/(?!tests\/|.*\.(test|md))/;

await git`git fetch --quiet --depth=100 origin master`;
const pinned = (await git`git rev-parse HEAD`.text()).trim();
const latest = (await git`git rev-parse origin/master`.text()).trim();
const changed = (await git`git diff --name-only ${pinned} ${latest}`.text()).split("\n").filter(Boolean);
console.log(JSON.stringify({ pinned, latest, changedFiles: changed.length, ported: changed.filter((path) => PORTED.test(path)) }, null, 2));
