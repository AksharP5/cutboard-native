# Cutboard Native

A native GPUI whiteboard that uses the actual Excalidraw TypeScript engine. The canvas and controls run in a native Wayland window. There is no browser or webview in the drawing editor.

The GUI, CLI, and MCP connect to one local document process and share edits, selection, revisions, and undo. Drawings stay on your computer. No account or API key is required.

**Status: under active development. Full Excalidraw feature parity is not yet established.** See [the parity ledger](docs/parity.md) for implemented, verified, and open behavior. Do not use a passing build as evidence of full parity.

## Build and run

Requires Bun, stable Rust, and the usual GPUI Wayland/X11, fontconfig, and xkbcommon development libraries.

```sh
git clone --recurse-submodules https://github.com/AksharP5/cutboard-native.git
cd cutboard-native
bun install --frozen-lockfile
bun run build
bun run scripts/install.ts
cutboard-native gui
```

Open a specific drawing with `bun run agent/cli.ts --file drawing.excalidraw gui`. A new file starts an empty drawing. An explicit file has its own engine socket; the default workspace uses `~/.local/share/cutboard-native/Untitled.excalidraw`.

## Agent control

Every command accepts JSON and uses the same document as the native app. Use `--file` or `--socket` consistently to choose the document.

```sh
bun run agent/cli.ts --file diagram.excalidraw commands
bun run agent/cli.ts --file diagram.excalidraw create '{"elements":[{"type":"rectangle","id":"api","x":100,"y":100,"width":200,"height":100,"label":{"text":"API"}}]}'
bun run agent/cli.ts --file diagram.excalidraw undo
bun run agent/cli.ts --file diagram.excalidraw export '{"format":"png","path":"diagram.png"}'
```

`help METHOD` shows that command's schema. `call METHOD @edits.json` reads parameters from a file. Use `-` to read JSON from stdin. `batch` commits several commands atomically in one undo step. Optional `expectedRevision` rejects edits based on stale state. Mutating requests are never automatically retried.

For MCP, configure a stdio server with executable `bun` and arguments:

```json
["/absolute/path/to/cutboard-native/agent/cli.ts", "--file", "/absolute/path/to/diagram.excalidraw", "mcp"]
```

MCP tool schemas come from the running engine's command manifest. CLI and MCP capabilities cannot silently drift into separate implementations. PNG export returns an image to MCP clients.

## Upstream updates

Excalidraw is pinned as a pristine submodule. Source aliases point directly to its element engine, renderer, and file handling. The native code implements platform integration and editor interactions.

```sh
bun run scripts/upstream.ts check
bun run scripts/upstream.ts update origin/master
```

The update command reports changed native-facing upstream files, runs compatibility tests, and restores the previous pin if checks fail. Review native interaction and visual changes before committing a new pin. An upstream React interaction change still needs a corresponding native implementation and acceptance check.

## Verification

```sh
bun test
bun run typecheck
cargo test
cargo build --release
```

The test root is limited to this project's tests. Excalidraw's own browser tests require its separate Vitest/browser setup and are not silently run under Bun.

## Local state

The engine listens on a user-owned Unix socket in a directory with mode `0700`; socket and lock files use `0600`. It detects duplicate engine owners and external file changes. Save is atomic and refuses unexpected overwrites. Explicit drawings need Save; the default untitled workspace autosaves.

MIT for original project code. See [third-party notices](THIRD_PARTY_NOTICES.md).
