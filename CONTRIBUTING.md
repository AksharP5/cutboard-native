# Contributing

## Where to start

The app on `main` is being replaced by a rewrite in Blood on the `blood-excalidraw-rewrite` branch. Fixes for `main` are still welcome. Open an issue before starting anything large, because the rewrite may already do it.

## Report a bug

Say what you did, what you expected and what happened. Add your Linux distribution, your compositor and the commit you built. If a drawing causes the problem, attach the smallest one that shows it. Issues are public, so leave private drawings out.

If Excalidraw itself does the same thing on [excalidraw.com](https://excalidraw.com), report it [to Excalidraw](https://github.com/excalidraw/excalidraw/issues).

## Change the code

Clone with `--recurse-submodules` and follow [Build and run](README.md#build-and-run). Then run what CI runs:

```sh
bun run assets:generate --check
bun run typecheck
bun run test
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

- `upstream/excalidraw` is an unmodified copy of Excalidraw. Don't edit it, and don't write a Rust version of something it already does.
- Properties the app doesn't know must survive opening and saving a drawing.
- One action by the user is one undo step, whether it comes from the window, the CLI or MCP.
- A bug fix needs a test that fails without it.
- Update `docs/parity.md` when you change what works.

Keep a pull request to one change, and show the result before and after. Your contribution is licensed under the [MIT license](LICENSE).
