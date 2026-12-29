# Cutboard architecture

Cutboard is a local, native Excalidraw written in Blood. One process holds the document, runs the editor and draws the window. The CLI and MCP server are the same binary talking to that process, so a person and an agent always edit the same drawing.

The behaviour is upstream Excalidraw's, ported function by function from the pinned submodule at `upstream/excalidraw`. Upstream is also the test oracle: suites in `oracle/` run its real source in Bun and write fixtures, and Blood tests compare against them. Never invent an algorithm where upstream has one, and never call something ported until a fixture from upstream passes.

## Packages

Each folder under `app/` is one Blood package. A package may only depend on packages above it in this table.

| Package | Owns | Upstream source |
|---|---|---|
| `geo` | points, bounds, affine, paths, curves, polygons, JS number semantics (`geo.js`) | `packages/math`, `common/src/{points,bounds}.ts` |
| `model` | element record, `Scene`, app state, constants, colors, JSON read/write, restore, new elements, fractional index, ids, app-state storage rules | `common`, `fractional-indexing`, `element/src/{newElement,typeChecks,Scene,mutateElement,fractionalIndex,groups,...}`, `excalidraw/data/{restore,json}.ts`, `appState.ts` |
| `sketch` | rough shapes, freehand outlines, laser trails | `packages/sloppy`, `perfect-freehand`, `packages/laser-pointer` |
| `raster` | display lists and the CPU rasterizer that turns them into pixels | Canvas2D |
| `typeface` | bundled fonts, shaping, measuring, glyph outlines, wrapping | `element/src/{textMeasurements,textWrapping,listMarker}.ts`, browser text layout |
| `mermaid` | Mermaid definitions: parsing, layout, SVG text and element skeletons | `excalidraw/mermaid.ts`, `@excalidraw/mermaid-to-excalidraw`, `pele` |
| `shape` | element geometry: bounds, collision, distance, shape generation, text layout, bindings, elbow routing, linear editing, resize, drag, frames, z-order, crop, flowchart, bucket fill, sticky notes, shape recognition, elements from skeletons | rest of `packages/element` |
| `history` | store, deltas, undo and redo | `packages/history` |
| `render` | static scene, interactive scene, snap lines, SVG and PNG export with the scene embedded | `excalidraw/renderer`, `excalidraw/scene`, `element/src/renderElement.ts` |
| `data` | clipboard formats and pasted HTML, tables and their charts, merging drawings and libraries, file types, what an export contains | `excalidraw/data/{reconcile,library,blob}.ts`, `charts`, `clipboard.ts` |
| `widget` | immediate UI toolkit over `raster` display lists | component primitives |
| `editor` | headless editor: pointer, keyboard, wheel, tools, text editing, actions, commands | `components/App*.ts*`, `actions`, `snapping.ts`, `lasso`, `eraser`, `wysiwyg` |
| `chrome` | toolbar, panels, menus, dialogs, sidebar, search, stats, help, command palette, i18n | `excalidraw/components` |
| `platform` | window, input, clipboard, dialogs, cursors, IME, presentation, paths | SDL3 |
| `access` | controls, focus and text selections for screen readers through AccessKit | |
| `web` | live pages in embeds: where they go, their web views and input | `App.renderEmbeddables`; WebKitGTK |
| `assets` | logos and pictures: the catalog, the logo index, research by Codex, downloads, checking and trimming | |
| `service` | local socket, command protocol, CLI, MCP, saved assets | |
| `cutboard` | `main`: wires everything together | |

The editor and the packages above `platform` are pure: no FFI, no clock, no randomness, no files. Time, random numbers and measured text come in as arguments or services, so every behaviour can be tested headlessly and gives the same result on Linux, macOS and Windows.

## Port rules

- Numbers are `f64`, as in JavaScript. Use `geo.js` for `Math.round`, `Math.max`, `Math.min`, `Math.sign`, `Math.hypot` and all trigonometry, which differ from Blood's, and `std.f64.pow(x, 3.0)` for `x ** 3`, which is not `x * x * x`.
- Keep upstream's constants, branch order and tie-breaking. Name functions after upstream's in snake_case so the two can be read side by side. Mention the upstream file once at the top of each Blood file.
- `Element` is a flat struct because `match` copies enum payloads. Read `e.points`, `e.container_id` and so on directly, after checking `e.ty`.
- Pass `Scene` or `[Element]` slices as read borrows. Mutating code takes `mut Scene`, changes `scene.elements[i]` in place and bumps versions through `Scene.touch`-style helpers in `model`.
- Cache by element id, `version` and `version_nonce`, never by address.
- Hot paths (pointer move, wheel, repaint) must not allocate per element, clone the scene, or do work for elements outside the viewport.
- Unknown JSON properties survive a load and save. Unknown element types are reported, not dropped.
- No emojis. Comments only where the code can't say it. `///` on public items.

## Editor

`app/editor` is the whole editor without a window. `Editor` is one struct: the scene, app state, files, library, store and history, fonts, caches, and what each tool remembers between events. Nothing in it reads a clock, a file or the clipboard.

- **In.** `Editor.handle(event, now)` takes one `Event` (`event.blood`), spelled like `platform.Event`. `Editor.run(action, source, now)` runs an action for a button, a menu, the CLI or an agent. `Editor.tick(now)` fires timers and steps animations; call it at `next_deadline()`, and on every frame while `is_animating()`.
- **Out.** All three return `Vec<Request>` (`request.blood`): the cursor, the clipboard, file choosers, links, exports. Answers come back as `Event.Reply`. Everything else is read from `Editor` after the call.
- **Commit.** After each event `settle` commits the store, as `componentDidUpdate` does, then runs what was put off with `Editor.defer` (`setTimeout(…, 0)`, `queueMicrotask`) and commits again. Code that changes the scene says how the change is stored with `e.store.schedule(…)`. An action says it by returning `.Done(capture)`.
- **Press.** `Press` is upstream's `pointerDownState`. A handler gets `mut e` and `mut p` separately, because the press is taken out of the editor while it runs. It holds ids, not positions: positions are good within one handler, until something reorders the scene. For scrollbar drags the window passes the last frame's `Overlay.scroll_bars` to `Editor.ui.scroll_bars`. The pan keeps the axis and takes the scale from each new frame.
- **Actions.** `ActionName` has every upstream action; `Action` adds the typed values. `perform` is the only way to run one. `is_enabled` is `predicate`, `is_checked` is `checked`, `key_test` is `keyTest`.

`dispatch.blood` sends events on. `pointer_down.blood`, `pointer_move.blood` and `pointer_up.blood` decide which tool gets them, in upstream's order, and `keyboard.blood` does the same for keys.

### Files, clipboard and links

The editor never touches the outside. It asks with a `Request` that has an `id` and goes on when `Event.Reply` brings the answer; an answer that nothing waits for any more is dropped.

- **Saving.** Each save or export is a `FileJob` in `save_file.blood`. A file dialog of the system neither adds the extension nor asks about the name with it, so `AskSavePath` only gets a place. The editor adds the extension, and when that changed the name it writes with `replaces: false`. If the answer is `Exists`, it asks the person first.
- **Opening.** `open_file.blood` reads and repairs a file whole before it changes anything, so a file that can't be read leaves the drawing as it was. Opening is one undo step. While files are dragged over the window, `Editor.file_drag()` says what dropping them would do, for the hint over the canvas.
- **Pictures.** `images.blood` puts placeholders on the canvas and asks for `PrepareImage`. `prepare_image` does that work and can run in the background. The batch is placed once all of its pictures have answered.
- **Pasting.** `clipboard.blood` decides what a paste is, in the order of `insertClipboardContent`. Everything with elements ends in `Editor.insert_elements`.
- **Links.** `links.blood` holds the icon, the tooltip and the popup's timing. `chrome` draws the popup where `link_popup_position` says and sends `LinkEdit`. It has to send `Submit` when the field goes away.

### Tools and actions

A handler that returns `bool` returns `true` when it used the event up, and then the caller does nothing more with it. The doc comment of each function names the upstream function and says when it is called.

| File | What it does |
|---|---|
| `text_tool` | the text tool's hover, its press, dragging out a width, `finish_new_text` |
| `text_editing`, `text_keys`, `text_press`, `text_view` | the text being edited: starting, writing, submitting; its keys, input methods and clipboard; the mouse in and beside it; its lines, caret and panels |
| `text_targets`, `text_wrap`, `action_text` | what a text would label, wrapping and its undo, `action_text` |
| `arrow_text` | texts at the ends of arrows, dragging a label along its arrow |
| `linear_tool` | drawing arrows and lines, the point editor, elbow segments, focus points, `action_shape` (finalize, line editor, polygon, pie slice, crop) |
| `flowchart` | Cmd or Ctrl and arrows grow a chart, Alt and arrows walk it |
| `freedraw`, `draw_shape` | the pen, from `event.samples`; the tool that turns a sketch into a shape |
| `ellipse_arc`, `bucket_fill`, `shape_switch` | pie slices, filling, changing shapes |
| `links`, `clipboard` | links and embedded pages; copy, paste, drop, images, library, files, and the answers in `on_reply` |
| `action_*` | the actions, by what they are about |

### The stroke under the pen

A further sample costs the same however long the stroke is, but for a few passes over its points that take nanoseconds each. `sketch.FreedrawInk` follows the stroke and gives its ink in closed pieces. Neighbours go along the line they were cut at in opposite directions, so filled together they cover exactly what the one outline does, to the pixel. A sample replaces the last piece, `raster` skips pieces outside of what is repainted, and `StaticScene` damages only what looks different. When the stroke grows to the left or upwards, all of it is repainted: upstream puts a drawing on whole pixels by its top left corner, so all of it moves by a part of a pixel.

`PEN_BENCH=<file> blood test app/render --release -k timing` writes what a sample costs for strokes of 100 to 20,000 points.

### Editing a text

The text area of upstream is `Editor.text_editor`, which holds a `widget.Field`: the same buffer, caret movement, undo and list markers as a text field of the interface. While it is open, keys, text, input methods and presses on the text go to it first, and what is typed is in the element at once. Upstream's canvas leaves the edited text out, since the text area shows it. Whoever shows the editor on a screen has to:

- pass `SceneInput.shows_edited_text`, which draws it over everything else, and `Editor.text_editor_view(now)` as `OverlayInput.typed`: the selection, the caret and the marks of an input method;
- paint again at `Editor.next_blink(now)`, when the caret goes on or off;
- give the caret in the window, `Editor.text_caret()`, to the system for its input method, and stop text input when it is `.None`.

A typed or pasted text stops growing at the panels beside it, and the view moves when the caret goes under one. Whoever draws the panels keeps `e.ui.panels` up to date.

**Words without spaces.** On a word shortcut or a double click, the window supplies the focused field with word endings from the system ICU dictionary when the text needs it. The field reuses those offsets only for matching text. The editor keeps Chromium’s rules for punctuation, spaces and other scripts. Record selections and word moves in Chromium with `oracle/typeface-words.ts`.

**Text waits for its fonts.** A character that no open font has is as wide as the box that stands for it, so nothing is measured before the installed fonts have been searched for it. Before each event, whoever drives the editor asks `Editor.waits_for_fonts(event)`. If the answer is yes, that event and all after it wait until `Fonts.add` has had the answer of the search, also when it found nothing. The window searches on a thread of its own and goes on drawing meanwhile (`Desk.held`). A drawing that is opened keeps the sizes in its file, so it waits for nothing.

`oracle/editor/text-area.ts` runs the real `App` in a real Chrome, since the text area is the browser's own work: keys, the mouse, undo and input methods, on wrapped, right to left, turned and labelled text. `text_area_tests.blood` replays that.

### Replaying upstream

The proof is the real `App`, driven in upstream's own vitest setup, against `Editor` given the same input. A script is one case in `app/editor/fixtures/<suite>.json`:

```json
{
  "name": "drag a rectangle",
  "elements": [],
  "state": { "gridModeEnabled": true },
  "steps": [
    { "do": "tool", "tool": "rectangle" },
    { "do": "down", "x": 10, "y": 10 },
    { "do": "move", "x": 60, "y": 40, "mods": "shift", "wait": 16 },
    { "do": "up", "x": 60, "y": 40 },
    { "do": "key", "key": "z", "code": "KeyZ", "mods": "ctrl" },
    { "do": "action", "name": "zoomIn" }
  ],
  "after": [
    { "elements": { "id0": { "x": 10 } }, "order": ["id0"], "state": { "zoom": 1 }, "undo": 1, "redo": 0 }
  ]
}
```

`elements` and `state` start the case. `wait` is how many milliseconds pass before the step, 0 if left out, and timers that fall due run first. `after` has one entry for each step, and each holds only what is different from the entry before it: changed properties by element id, `null` for one that was removed, the order of the elements, the watched state, and the lengths of the two stacks.

The recorder saves the `seeds` of new elements because a hand-drawn stroke affects hit testing. It also saves `previewSeeds` in order when the pending flowchart nodes change. Their arrows can move the viewport before the nodes enter the scene. An id in the state that never was in the scene, like that of a preview, is `unseen`.

| `do` | Fields |
|---|---|
| `down`, `move`, `up`, `cancel` | `x`, `y`, `button` (0 to 5), `device` (`mouse`, `pen`, `touch`), `id`, `mods`, `pressure`, `clicks` (2 for the second press of a double click), `buttons` where the presses before do not tell what is held |
| `wheel` | `x`, `y`, `dx`, `dy`, `mods`, `buttons` |
| `key` | `key`, `code`, `mods`, `up` for the release, `repeat` for a key that is held |
| `tool` | `tool`, `locked` |
| `action` | `name`, `value` |
| `actions` | `actions`: what a control of the interface ran, each with `name` and `value`; `via` is `contextMenu` for an item of that |
| `stats` | the stats panel: `property` with the `text` typed and `by` `enter` or `blur`, or `drag` (`start`, `move`, `end`) with `x` and `shift`, or `toggle` for a section |
| `search` | the search panel: `query`, `go` (`next`, `previous`) or `focus` with the number of a result |
| `type`, `write` | `text`: typed over the selection of the edited text, or over all of it |
| `select`, `caret` | `from` and `to` in the edited text, in bytes: selected, or where the selection has to be |
| `paste` | `text` and `elements`, into the edited text; without one, `text`, `html` and `files` onto the canvas |
| `leave`, `away`, `back` | the keyboard goes elsewhere in the page; the window loses and gains it |
| `change` | `id` and `update`: what a collaborator changed |
| `panels` | `sidebar`, `stats` and `stylesPanel` as `[left, top, right, bottom]` |
| `menu` | `name` of an item of the open context menu |
| `viewport` | the options of `setViewport`, with ids for elements; without a `target` it lets the viewport go |
| `frameName` | `text` typed into the field for the name of a frame, `null` for Enter |
| `state` | `patch`: state by upstream's names |
| `set` | `tool`, `elements` and `state`: what a test of upstream changed without an event |
| `paste` | `text`, `html`, `files` on the clipboard, `isPlain` |
| `clipboardKey` | `key`: `c` or `x` |
| `drop` | `x`, `y`, `mods`, `files`, `text`, `library` (its JSON), `libraryItems` (ids) |
| `link` | `what`: `type`, `edit`, `remove`, `confirm` or `cancel`; `value`, `element` |
| `exportImage` | `kind`, `toClipboard`, `selectedOnly` |
| `restoreLibrary`, `insertLibrary` | `text`; `ids` |
| `chart` | `kind`: `bar`, `line`, `radar` or `text`, in the dialog for a pasted table |
| `toastButton` | nothing |
| `focus` | `gained`: whether the window got the keyboard or lost it |
| `wait` | nothing, only time passes |

A case with `scrollbars: true` enables upstream's `renderScrollbars` and paints the canvas before each step for hit testing. A step may have `answers`: what the person and the system say while it runs (`Answers` in `oracle/editor/browser.ts`). In a case with `inWorld`, `after` has `out`: what was copied, written, asked and opened.

`mods` is any of `shift`, `ctrl` and `alt`, separated by spaces.

To record, set `EXCALIDRAW_APP` to a copy of upstream with its dependencies installed.

- **Scripts of our own.** `oracle/editor/suites/<suite>.ts` exports `cases`; `basics.ts` is the shortest and `random.ts` has seeded scenes and moves for long sessions. `bun --tsconfig-override=oracle/tsconfig.json oracle/editor/run.ts <suite>` plays them. `REPLAY_CASE` records only the cases with that in their name. `REPLAY_FROM=1000` and `REPLAY_TIMES=10` try other and more seeds; do not commit what that writes.
- **Upstream's own tests.** `run.ts --upstream move element/resize` runs those test files and writes down the events they fire, as `upstream-<name>.json`. A case ends where its test does something that has no step, like dropping a file, and the recorder prints `[ends]` with the name of the test and the reason. `SKIPPED` and `ENDS_TYPING` in `upstream.test.tsx` have the tests that are left out, or left where they type, and why.
- **Playing.** Add `test "<suite>" { provide { std.sys.SystemFs, std.tasks.PoolTasks } { check_suite("<suite>")? } }` to the file of your part, as `replay_core_tests.blood` does.
- **Elements of a script** come from upstream's `API.createElement`, which drops what it does not know. `LEFT_OUT` in `replay.test.tsx` puts back what our scripts use, like `link` and `crop`: add a property there before a script relies on it.
- **What jsdom lacks.** It has no layout, so `Recorder.isOverTyping` finds out whether a press goes to the text area or the canvas, and the text area does not place its caret by a press, move it by keys or scroll. `text_editing_tests.blood` covers that part.
- **A new kind of step** is a method that calls `Recorder.step` and an arm in `play` of `replay_tests.blood`. Everything a browser fires as an event of its own is a function of its own there: React handles one before the next. More state to watch is a line in `Recorder.state` and one in `state_json`; state to set, one in `patch_state`, which also takes `imageSizes` (the natural size of each image that has loaded) and `arcUnit`. What a panel shows is compared by the cases that set `watch` to a function of `panels.ts`; `panel_json` has the other side.

## Service

`app/service` is how anybody but the person at the window gets at a drawing, and how drawings get to disk. `cutboard` is one program: `service.start(args, …)` does what the command line asks, and returns `.Window` when a window has to be opened.

- **`Session`** answers one command at a time on one `Editor`. `schema.blood` and the `commands_*.blood` lists are the only definition of a command: `Command.accept` checks parameters against it at the boundary, and `cutboard commands` and MCP's `tools/list` print it. A command is one of four kinds: it reads, edits, steers the interface, or is about the web pages in the window (`Hosted`). An edit is one undo step, or nothing at all when any part of it fails.
- **`Host`** is a process that has a drawing open: a `Session`, the drawing's lock, and the clients that asked to hear about changes. A window keeps its drawing. A host without one (`serve`, `rpc`, `mcp`) saves by itself and hands the drawing over when a window wants it. A single call on a drawing that nobody has open reads, changes and saves the file, and ends.
- **Calls about pages.** `Host.take_page_call` checks one and leaves it in `Host.page_calls`. The window gives it to `web.Pages` and answers when the page has, which may be many frames later; other calls and the drawing go on. A host without a window refuses them.
- **Fonts.** A call waits for its fonts as an event of the editor does. `Session.look_for_fonts` goes through the parameters and, when the drawing changed, its texts. A window keeps the call in `Host.waiting`; without a window `Session.load_fonts` searches before the call goes on.
- **`Door`** is the socket. `Door.work` runs in its own fork and only moves lines, so a slow client never holds up drawing. `Host.turn` takes what arrived and answers. One JSON object per line: `{"id":1,"method":"get_scene","params":{}}`. Linux and macOS use a Unix socket (0600, in a folder that is 0700). Windows uses a port on the loopback address whose first line must be a secret, so no web page gets an answer. Linux and macOS use the same local port scheme if the automatic socket path is too long. An explicit `--socket` still uses the requested path.
- **Errands.** Searching for assets, downloading one and reading its picture take longer than drawing may wait. `Host.send_off` hands these to threads of the `Door` (`errand.blood`) and answers when they come back; the window uses the same threads with `Host.run`, and finds what came of it in `Host.outcomes`. A search ends when it is cancelled, when the client that asked is gone, or when the program ends. `assets.fetch_public` is the only way to download, and refuses every address that isn't public, after each redirect too.
- **Files.** `places.blood` says where everything is; `CUTBOARD_HOME` moves it all, for tests. Locks and sockets are in a folder that only depends on `HOME`, so that an MCP server started without the variables of the desktop still finds the window. The untitled drawing saves itself. For other drawings a copy of unsaved work is kept, and comes back at the next start. Replacing a change made by another program needs confirmation. Cutboard keeps the file from before the first save and, separately, the latest outside edit replaced after that. What is saved by itself while a window is open is written beside the file by a worker, and the window only moves it into place (`Draft`), so that drawing never waits for the disk. The first start copies what the version before this one kept, and leaves the originals alone.
- **Projects.** A project is a folder, and its pages are the drawings directly in it; no other file says so. `make_folder`, `make_page` and `pages_in` do the work for the commands and for the window, whose `projects.blood` follows the drawing to its folder. A page or project is only made once the question about unsaved work is answered, and never over a file that is there.
- **Links.** The installed program answers `cutboard-native:` links. One to an element shows it in its drawing. One from the libraries website goes to the window that was used last, which gets the library, from the addresses that upstream allows, and asks before adding it.

`app/service_dev` is the same program without a window, for trying things and for `processes.test.ts`, which starts real processes and uses the official MCP client. Its `stand_in` shows all that a window has to do for the service.

## Web pages

`app/web` shows the pages of embeds and of generated frames. `Pages.update` follows the drawing once a frame and gives orders to the web views, which report back; nothing waits for an answer. On Linux the views are WebKitGTK's in a process of their own (`serve*.blood`), rendered out of sight and drawn by the canvas. On macOS and Windows they are the system's and lie over the canvas (`overlay.blood`, `mac.blood`, `windows.blood`). On macOS a page in fullscreen gets a screen of its own. AppKit can then move the window behind it to where it opened, so `mac.blood` saves the window's place and puts it back.

Each view loads the outer document of `page.blood`, with upstream's iframe in it. Its sandbox keeps a page from opening dialogs, so there are no commands for these.

Generated HTML stays in the drawing as written. When the view loads it, `source.blood` inserts upstream's content security policy after any leading doctype and encodes the result as a data URL. Moving or resizing the element leaves the document running. The outer document displays errors as plain text, including an error if the encoded URL would exceed 2 MiB. The `web` oracle compares the URLs, size limit and iframe attributes with Excalidraw.

`agent.blood` has what an agent asks of a page:

- `Pages.ask` returns a number at once, and `Pages.take_replies` has the answer with that number later. Each page answers one ask at a time, in order, and has 25 seconds.
- While an agent uses a page, all of it is rendered, at its own size or larger, wherever it is and however far the person has zoomed out. Positions are CSS pixels of the page.
- The events go straight to the page's own web view and never through the window, so the person's pointer, focus and undo steps don't change. A person who clicks into the same page takes over.
- `inspect` is answered by a second script that runs inside the iframe and talks to the outer document through a `MessagePort`.
- `want.blood` has what a page can open: a list, a file field, a colour field or a download. Whoever brought it about answers it, the agent with `choose` or the person in a dialog of the system.

A page that an AI is writing is a job of the `Session` until it is finished, as in upstream's `magicGenerations`. `Desk.follow_pages` passes the jobs on to the editor, which doesn't activate such a page, and to `Pages`, which streams the HTML into it.

## Widget

`app/widget` is the toolkit that `chrome` draws the interface with. The application keeps all state in its own structs. A function describes the whole interface from that state, and runs again whenever something may have changed. A control returns what happened to it from the call that describes it:

```
if ui.button("Undo", icon: .Some(Icon.Undo), disabled: !can_undo) { run(.Undo) }
let _ = ui.checkbox("Background", mut state.export_background)
let anchor = ui.last()
state.is_menu_open = ui.menu(state.is_menu_open, anchor, name: "Main menu") { ui => ... }
```

`Ui` itself keeps only what no application wants to know: focus, hover, scroll offsets, the caret and undo of text fields, timers and running animations.

- **Loop.** Give each input event to `event(event, now)`, and time to `advance(now)` at `next_wake()`. If `is_stale()`, call `frame(screen, now, fonts, describe)`. Then, for each rectangle of `take_damage()`, `paint` it into a display list and render that, scaled by `Screen.scale`. `take_requests()` holds what the window must do with the clipboard, `cursor()` and `caret()` what it must show. With no event and no wake there is no work.
- **Whose event.** `event` returns `.Ui` or `.Canvas`. A press belongs to one of them until its release, wherever the pointer goes. A press beside an open menu closes it and still reaches the canvas; a dialog lets nothing through. Keys go to the canvas unless a control or an open overlay uses them.
- **Layout.** `row`, `column` and `stack` take a `Box`: `w` and `h` as `Hug`, `Px`, `Fill` or `Part`, `gap`, `pad`, `grow`, `wrap`, limits and alignment as in flexbox, and `pin` for a place of its own. `float` hangs a box on another one, flipped or shifted to stay on the screen; menus, popovers, dialogs and tooltips are floats. `hole` leaves room for the drawing and says where. `ui.is_rtl` mirrors everything.
- **Identity.** A control is known from one frame to the next by its key, which is its name unless `key` is given, within the boxes around it. Wrap rows that share names in `scope(key)`.
- **Repainting.** The new description is compared with the last. If it is the same, nothing is laid out. Otherwise only the rectangles of what looks different are damaged. Hover, press and focus are looks of one description, so a pointer passing over buttons describes nothing, unless the interface asked `is_hovered`.
- **Time and motion.** Animations and delays follow the `now` that is passed in and end by themselves. `is_calm` is the reduced motion setting: things jump to where they end.
- **Accessibility.** `access()` lists every control with role, name, value, state and bounds, parents first. Tests find controls with `find(role, name)` and work them through `event`. When the system asks for the tree, `app/access` publishes the controls reachable in the current menu or dialog, or the full window when focus is unrestricted. A control keeps its widget ID. While editing, the canvas label is a text area alongside the controls. The bridge maps the editor’s byte offsets to AccessKit text runs, keeping soft wraps, hard line breaks and changes in writing direction distinct. Character positions come from the same laid-out graphemes and transforms as the display. Focus, click and selection requests go through the SDL event queue. The window checks that the target still exists and that its text still matches before moving the caret. The tree stays idle until an accessibility client asks for it.
- **Focus ring.** Drawn when a browser would match `:focus-visible`: after a key without Ctrl, Alt or Meta, or a press on the canvas, and not after a press on a control.
- **Code.** A `text_area` with `FieldStyle.code` numbers its lines, paints the ranges in `inks`, marks the line that is `wrong` and keeps the indentation on Enter.

`theme.blood` and `icon_data.blood` are generated from upstream's SCSS and `icons.tsx` by `scripts/widget-theme.ts` and `scripts/widget-icons.ts`. Colors on controls come from `ui.theme`, never from literals. To see every widget, `WIDGET_GALLERY=<folder> blood test app/widget -k gallery` writes pictures; `WIDGET_BENCH=<file> blood test app/widget --release -k timing` writes timings.

## Oracle

After `bun install`, run `bun run typecheck` to check the recorders, scripts and service tests against the pinned Excalidraw source. The editor scripts run inside upstream's test folder. TypeScript uses `rootDirs` to resolve those same imports in this checkout.

`bun --tsconfig-override=oracle/tsconfig.json oracle/<suite>.ts` writes `app/<package>/fixtures/<suite>.json` through `oracle/fixture.ts`. Use its seeded `rng`; cover ordinary cases, edge cases, and a few hundred random ones. Keep each fixture under about 1 MB. Compare floats with a relative tolerance of 1e-9 unless upstream's result is exact, and say why when a looser one is needed.

The last digit of `Math.sin` and its like is the engine's own, and a number a digit off can turn a corner or a bound arrow another way. Chrome is the reference: since V8 15.1 its `sin`, `cos` and `tan` are the nearest doubles, which `app/geo/trig.blood` computes too. Node 26 and older, and Bun, give other digits. So record whatever depends on angles, lengths or curves with Node 27 or later:

- `CUTBOARD_NODE=<node 27> bun --tsconfig-override=oracle/tsconfig.json oracle/v8.ts geo shape mermaid` runs those suites in it.
- For `oracle/editor/run.ts`, put the folder of Node 27 first in `PATH`.

Two suites need a browser. `oracle/raster-images.ts` takes Chrome from `PATH` as `chromium`. `oracle/chrome-hints.ts <address>` plays in upstream's built app, served at that address.

Do not write `sort(() => r.next() - 0.5)` in a suite: engines sort differently, so the cases would too. Use `r.shuffle`.

## The running window

`scripts/e2e` starts the built app on a headless desktop of its own and uses it with a mouse and a keyboard. `python3 scripts/e2e/agents.py --shots build/shots` goes through what agents do with pages, next to a person who draws, and through a generated page. `projects.py` works on a folder of pages, and `assets.py` finds a logo on a stand-in for the web.

On Linux, `blood build web.demo.main -o build/web-demo` and `python3 scripts/e2e/web.py build/web-shots` exercise a page served on loopback. SDL opens the file dialogs and a stand-in for Zenity chooses files from the temporary home or cancels. The test checks the uploaded names and contents and reads the download back.

`python3 scripts/e2e/audio.py build/cutboard` checks playback and mute on Linux. It needs `pulseaudio`, `pactl`, `parec` and the GStreamer PulseAudio plugin. The test starts a private server with a single null sink so no sound reaches the speakers.

## Commands

`blood check`, `blood lint`, `blood test app/<package>`, `blood build cutboard.main -o build/cutboard`.
