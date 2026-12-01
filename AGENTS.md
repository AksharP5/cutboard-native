# Cutboard Native

This is a native GPUI client of the pinned upstream Excalidraw engine. Do not replace upstream algorithms with approximate Rust ports. Keep document state and undo in one long-lived Bun engine process. The native UI, CLI and MCP use the same command interface and the same running document.

Read `docs/parity.md` before claiming compatibility. Missing or unverified behavior stays explicitly open. Passing a small test suite does not establish complete parity.

Commands: `bun install`, `bun run test`, `bun run typecheck`, `cargo check`, `cargo test`, `cargo build --release`.

The upstream submodule is unmodified. Updates go through `scripts/upstream.ts` and compatibility checks. Preserve unknown document properties. Validate inputs at the command boundary. Mutations must be atomic, undoable, and observable by all attached clients.

Reuse the checkout's Cargo target directory. Remove isolated build caches and temporary packaged runtimes after their consumers have stopped. Preserve drawings, recovery data, sessions, backups and verification receipts; check live process paths before removing a runtime.

During parallel implementation, the root agent owns Cargo files, `src/`, installation, and project documentation. Engine owner owns `engine/document.ts`, `engine/server.ts`, `engine/protocol.ts`, and `tests/engine.test.ts`. Rendering owner owns `engine/upstream.ts`, `engine/render.ts`, `engine/files.ts`, `tests/upstream.test.ts`, and `scripts/upstream.ts`. Agent integration owner owns `agent/` and `tests/agent.test.ts`. Coordinate interface changes before changing another owner's files.
