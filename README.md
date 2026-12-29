# Cutboard

A local, native [Excalidraw](https://excalidraw.com) for Linux, macOS and Windows. It opens and saves the same `.excalidraw` files, and your agents can edit the drawing you have open through a command line and an MCP server.

![Two flowcharts in the Cutboard window](docs/cutboard.png)

Drawings stay on your computer, and there is no account. Cutboard goes online only when you open a link, show an embedded web page, browse the public libraries, look for logos and pictures or paste a web page with pictures in it.

It is written in [Blood](https://github.com/anomalyco/blood) and draws its own pixels, without a browser engine. The editor is a port of Excalidraw's source, tested against recordings of the real one. This is an independent project. It is not made or endorsed by Excalidraw.

Find packaged builds on [GitHub Releases](https://github.com/AksharP5/cutboard-native/releases). See the installation instructions for [Linux x86-64 and ARM64](docs/building.md#linux), [Windows x86-64](docs/building.md#windows) and [Apple silicon Macs](docs/building.md#macos).

Cutboard is still in development. Linux is the best tested. See [known differences from Excalidraw](docs/parity.md).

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

Cutboard keeps a copy of unsaved work and brings it back at the next start. If another program changed the file in the meantime, Cutboard asks before replacing it. If you start Cutboard with a damaged file and there's no recovery copy, it shows the error and opens your autosaved Untitled drawing when available.

Before the first save to an existing file, Cutboard backs up the file. If you later choose to replace another program's changes, the latest version you replaced gets its own backup with a `conflict-` prefix. Look in `~/.local/state/cutboard/backups` on Linux, `~/Library/Application Support/Cutboard/backups` on macOS or `%LOCALAPPDATA%\Cutboard\backups` on Windows.

A project is a folder, and each drawing in it is a page. **New project** and **Open project** are in the menu. The Pages tab of the sidebar lists the pages of the folder that the open drawing is in, opens them and makes new ones.

## Agents

The window, the command line and the MCP server are one program. A command goes to the window that has the drawing open, and shows up there at once. Without a window, it changes the file and saves it. Each call is one undo step.

```sh
cutboard --file plan.excalidraw create '{"elements":[{"type":"rectangle","id":"api","x":100,"y":100,"width":200,"height":100,"label":{"text":"API"}}]}'
cutboard --file plan.excalidraw import_mermaid '{"definition":"flowchart LR\n  A --> B","x":600,"y":150}'
cutboard --file plan.excalidraw export '{"format":"png","path":"plan.png"}'
```

`cutboard commands` lists every command with its JSON schema, and `cutboard help create` shows one. Leave out `--file` for the untitled drawing. Parameters can also come from a file (`@edits.json`) or from stdin (`-`).

For a drawing embedded in a PNG or SVG, save an editable copy before making one-off edits. For example, run `cutboard --file plan.png save '{"path":"plan.excalidraw"}'`, then use `--file plan.excalidraw`. Exporting over the open picture is blocked so its drawing stays intact.

- `batch` runs several commands as one undo step. If one fails, none of them happen.
- `expectedRevision` refuses an edit when the drawing changed since you read it.
- `undo` works across calls as long as a window, `serve`, `rpc` or `mcp` has the drawing open.

Agents can also find logos and pictures and put them in the drawing. A person does the same in the Assets tab of the sidebar.

```sh
cutboard --file plan.excalidraw asset_search '{"query":"Astro","context":"web framework"}'
cutboard --file plan.excalidraw asset_import @candidate.json   # a result, without its previewDataURL
cutboard --file plan.excalidraw asset_place '{"id":"8efc20ddd61a99f25b07bbb9b71cc7b4","x":100,"y":100}'
```

- `asset_search` looks in a list of logos that comes with Cutboard, then on [SVGL](https://svgl.app). `context` tells names apart that several things have. With `"research":true`, or for any picture that is not a logo, it asks the [Codex CLI](https://github.com/openai/codex), which has to be installed and signed in. Codex gets the query and the context, and nothing of the drawing.
- `asset_import` saves the picture for all drawings, with its source and licence, and places it. `asset_list` names what is saved.
- `asset_cancel` ends a search by its `jobId`.

Cutboard only goes to the web for this when somebody searches or imports, and never to an address in your own network.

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

### Web pages in a drawing

An agent can use a page that is embedded in the drawing, while you go on drawing: your mouse, your keyboard and your undo steps are left alone. Pages only run in a window, so the drawing has to be open in one.

```sh
cutboard --file plan.excalidraw get_embeds
cutboard --file plan.excalidraw embed_browser '{"id":"ID","operation":"inspect"}'
cutboard --file plan.excalidraw embed_browser '{"id":"ID","operation":"pointer","input":{"x":120,"y":80}}'
cutboard --file plan.excalidraw embed_browser '{"id":"ID","operation":"ime","input":{"action":"commit","text":"Hello"}}'
cutboard --file plan.excalidraw embed_browser '{"id":"ID","operation":"key","input":{"key":"Enter"}}'
cutboard --file plan.excalidraw embed_browser '{"id":"ID","operation":"screenshot","input":{"path":"page.png"}}'
```

- `inspect` answers with the address, the title, the text and everything that can be clicked, each with its position. `screenshot` without a path returns a picture over MCP.
- `scroll` turns the wheel, `restart` loads the page again, and `fullscreen` shows it to you on the whole window.
- When a page opens a list, a file field, a colour field or a download, the answer says so in `asks`, and `choose` answers it: `{"index":2}`, `{"paths":["notes.txt"]}`, `{"color":"#ff8800"}` or `{"path":"report.csv"}`.
- A link that wants a new window opens nothing. It comes back in `links`.
- `set_active_embed` hands a page to you, as your own click on its middle does. `browser_audio` mutes or unmutes all pages. On Linux, `playing` lists the IDs of pages playing audio, even while muted.

On macOS and Windows an agent can only `inspect`, `restart` and show a page `fullscreen`.

### A page made from a sketch

An agent can turn what is inside an AI frame into a page. It writes the HTML itself, and no other service is called. `cutboard rpc` or MCP keeps the job open between the calls:

1. `generation_begin` with a `frameId` starts a job, or `select_magicframe_tool` puts a frame around your selection and starts one. The answer has the elements of the sketch.
2. `generation_partial` sends the HTML so far. The window shows it while it grows.
3. `generation_finish` with `{"status":"done","html":"…"}` puts the page into the drawing, where you can use it. `generation_cancel` stops.

Generated pages can run scripts. They cannot open popups, start downloads, submit forms or load nested frames. If the encoded preview exceeds 2 MiB, you can still copy the original HTML from the drawing.

You can ask for one yourself: select an AI frame and press the wand beside it. The job waits in `get_generations` until an agent takes it over with `generation_claim`. The cross beside the page stops it.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to report a bug and change the code. [Architecture](docs/architecture.md) explains how the program is put together. Report security problems [privately](SECURITY.md).

## License

[MIT](LICENSE). Cutboard contains ports of Excalidraw and other projects, and their fonts. [Third-party notices](THIRD_PARTY_NOTICES.md) has their licenses.
