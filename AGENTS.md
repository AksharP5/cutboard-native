# Cutboard

A local, native Excalidraw for Linux, macOS and Windows, written in [Blood](https://github.com/anomalyco/blood) with SDL3. Users draw in it; their agents edit the same drawing through the CLI and MCP server. Everything stays on the user's computer.

Read `docs/architecture.md` before changing code. It has the package table, the port rules, and how the editor and the interface toolkit work. `docs/parity.md` lists what differs from Excalidraw and what is unverified: read it before claiming anything is compatible, and update it when that changes.

## Rules

- Behaviour is upstream's, ported from the pinned submodule `upstream/excalidraw`, which is read-only. Upstream's real source, run in Bun, is the test oracle. Never write an expected value by hand or with our own code where upstream can produce it.
- One process owns the document. The window, the CLI and the MCP server run the same commands on it, and one user action is one undo step.
- Unknown properties in a drawing survive a load and a save. Input is checked once, where it enters.
- No network requests except the ones the user asks for: opening a link, showing an embedded page, browsing public libraries, searching for and importing assets, pasting a page with pictures.
- Never touch a user's drawings, recovery files or sessions in tests: use a temporary home folder. Never open test windows on a live desktop: `scripts/e2e/desktop.py` starts a headless one.
- Tests live beside the code in `*_tests.blood`. `blood build` skips files named `*_test.blood` and `*_spec.blood`.

## Commands

```sh
scripts/build/blood.sh                          # install the pinned Blood
blood check                                     # everything
blood test app/shape                            # one package
blood build cutboard.main -o build/cutboard     # the app, for this machine
bun install && bun --tsconfig-override=oracle/tsconfig.json oracle/geo.ts   # write one suite's fixtures from upstream
```

Releases for each system: `docs/building.md`.
