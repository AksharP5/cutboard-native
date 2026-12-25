# Contributing

## Report a bug

Say what you did, what you expected and what happened. Add your operating system and the commit you built, and on Linux your desktop. If a drawing causes the problem, attach the smallest one that shows it. Issues are public, so leave private drawings out.

Try the same thing on [excalidraw.com](https://excalidraw.com) first. If it happens there too, report it [to Excalidraw](https://github.com/excalidraw/excalidraw/issues). [What differs from Excalidraw](docs/parity.md) lists the differences we chose.

## Change the code

Open an issue before starting anything large. Cutboard does what Excalidraw does, so a feature that Excalidraw doesn't have needs a good reason.

Read [Architecture](docs/architecture.md), then build as the [README](README.md#build-and-run) says. Before you open a pull request:

```sh
blood check
blood test app/shape      # each package you changed
```

- Behaviour comes from Excalidraw's source, pinned in `upstream/excalidraw`. Get it with `git submodule update --init`, and don't edit it. Port what is there rather than writing something similar.
- Expected values in tests come from running that source. [Architecture](docs/architecture.md#oracle) says how to record them.
- Properties that Cutboard doesn't know must survive opening and saving a drawing.
- One action is one undo step, whether it comes from the window, the command line or MCP.
- A bug fix needs a test that fails without it.
- Update [docs/parity.md](docs/parity.md) when what you change is listed there.

The end-to-end tests drive the real window on a private desktop that they start themselves, on Linux only. They need sway, grim, xkbcli and Python 3:

```sh
blood build cutboard.main -o build/cutboard
python3 scripts/e2e/draw.py
python3 scripts/e2e/documents.py
```

Keep a pull request to one change, and show the result before and after. Your contribution is licensed under the [MIT license](LICENSE).
