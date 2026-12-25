# Cutboard

A local, native [Excalidraw](https://excalidraw.com) for Linux, macOS and Windows. It opens and saves the same `.excalidraw` files, and your agents can edit the drawing you have open through a command line and an MCP server.

![Two flowcharts in the Cutboard window](docs/cutboard.png)

Drawings stay on your computer, and there is no account. Cutboard goes online only when you open a link, show an embedded web page, browse the public libraries or paste a web page with pictures in it.

It is written in [Blood](https://github.com/anomalyco/blood) and draws its own pixels, without a browser engine. The editor is a port of Excalidraw's source, tested against recordings of the real one. This is an independent project. It is not made or endorsed by Excalidraw.

**Status:** in development, and there are no releases yet. It runs on all three systems, and Linux is the best tested. [What differs from Excalidraw](docs/parity.md) also lists what nobody has checked.

## Build and run

You need SDL 3.4 with its headers (`sdl3` on Arch, `brew install sdl3` on macOS) and clang.

```sh
git clone https://github.com/AksharP5/cutboard-native.git
cd cutboard-native
scripts/build/blood.sh                          # installs the pinned Blood in ~/.blood
export PATH="$HOME/.blood/bin:$PATH"
blood build cutboard.main -o build/cutboard
build/cutboard
```

To install it with a menu entry and file types, or to build for Windows, see [Building Cutboard](docs/building.md).

On Linux, web pages inside a drawing need WebKitGTK. Everything else works without it.

## Files

```sh
cutboard                      # the untitled drawing, which saves itself
cutboard plan.excalidraw      # a file, saved with Ctrl+S
```

Cutboard keeps a copy of unsaved work and brings it back at the next start. If another program changed the file in the meantime, Cutboard doesn't write over it.

## Agents

The window, the command line and the MCP server are one program. A command goes to the window that has the drawing open, and shows up there at once. Without a window, it changes the file and saves it. Each call is one undo step.

```sh
cutboard --file plan.excalidraw create '{"elements":[{"type":"rectangle","id":"api","x":100,"y":100,"width":200,"height":100,"label":{"text":"API"}}]}'
cutboard --file plan.excalidraw import_mermaid '{"definition":"flowchart LR\n  A --> B","x":600,"y":150}'
cutboard --file plan.excalidraw export '{"format":"png","path":"plan.png"}'
```

`cutboard commands` lists every command with its JSON schema, and `cutboard help create` shows one. Leave out `--file` for the untitled drawing. Parameters can also come from a file (`@edits.json`) or from stdin (`-`).

- `batch` runs several commands as one undo step. If one fails, none of them happen.
- `expectedRevision` refuses an edit when the drawing changed since you read it.
- `undo` works across calls as long as a window, `serve`, `rpc` or `mcp` has the drawing open.

For MCP, add a server to your client that runs over stdio. Use absolute paths:

```json
{
  "mcpServers": {
    "cutboard": {
      "command": "/absolute/path/to/cutboard",
      "args": ["--file", "/absolute/path/to/plan.excalidraw", "mcp"]
    }
  }
}
```

Its tools are the same commands. `export_file` with `"format":"png"` and no path returns a picture, so an agent can see what it drew.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to report a bug and change the code. [Architecture](docs/architecture.md) explains how the program is put together. Report security problems [privately](SECURITY.md).

## License

[MIT](LICENSE). Cutboard contains ports of Excalidraw and other projects, and their fonts. [Third-party notices](THIRD_PARTY_NOTICES.md) has their licenses.
