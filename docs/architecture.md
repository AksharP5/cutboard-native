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
| `editor` | headless editor: pointer, keyboard, wheel, tools, text editing, actions, commands | `components/App*.ts*`, `actions`, `snapping.ts`, `lasso`, `eraser`, `wysiwyg` |
| `widget` | immediate UI toolkit over `raster` display lists | component primitives |
| `chrome` | toolbar, panels, menus, dialogs, sidebar, search, stats, help, command palette, i18n | `excalidraw/components` |
| `platform` | window, input, clipboard, dialogs, cursors, IME, presentation, paths | SDL3 |
| `service` | local socket, command protocol, CLI, MCP | replaces `agent/` |
| `cutboard` | `main`: wires everything together | |

Everything below `platform` is pure: no FFI, no clock, no randomness, no files. Time, random numbers and measured text come in as arguments or services, so every behaviour can be tested headlessly and gives the same result on Linux, macOS and Windows.

## Port rules

- Numbers are `f64`, as in JavaScript. Use `geo.js` for `Math.round`, `Math.max`, `Math.min` and `Math.sign`, which differ from Blood's.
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
- **Press.** `Press` is upstream's `pointerDownState`. A handler gets `mut e` and `mut p` separately, because the press is taken out of the editor while it runs. It holds ids, not positions: positions are good within one handler, until something reorders the scene.
- **Actions.** `ActionName` has every upstream action; `Action` adds the typed values. `perform` is the only way to run one. `is_enabled` is `predicate`, `is_checked` is `checked`, `key_test` is `keyTest`.

`dispatch.blood` sends events on. `pointer_down.blood`, `pointer_move.blood` and `pointer_up.blood` decide which tool gets them, in upstream's order, and `keyboard.blood` does the same for keys.

### Files, clipboard and links

The editor never touches the outside. It asks with a `Request` that has an `id` and goes on when `Event.Reply` brings the answer; an answer that nothing waits for any more is dropped.

- **Saving.** Each save or export is a `FileJob` in `save_file.blood`. A file dialog of the system neither adds the extension nor asks about the name with it, so `AskSavePath` only gets a place. The editor adds the extension, and when that changed the name it writes with `replaces: false`. If the answer is `Exists`, it asks the person first.
- **Opening.** `open_file.blood` reads and repairs a file whole before it changes anything, so a file that can't be read leaves the drawing as it was. Opening is one undo step.
- **Pictures.** `images.blood` puts placeholders on the canvas and asks for `PrepareImage`. `prepare_image` does that work and can run in the background. The batch is placed once all of its pictures have answered.
- **Pasting.** `clipboard.blood` decides what a paste is, in the order of `insertClipboardContent`. Everything with elements ends in `Editor.insert_elements`.
- **Links.** `links.blood` holds the icon, the tooltip and the popup's timing. `chrome` draws the popup where `link_popup_position` says and sends `LinkEdit`. It has to send `Submit` when the field goes away.

### Open files

Each of these has its real signatures, and its callers are in place, but not its behaviour. Whoever takes a file can change everything in it, and add fields to its struct, without touching the core. Two lists keep unfinished things out of reach: `is_tool_supported` in `tools.blood` and `is_available` in `perform.blood`. Remove a tool or an action from its list when it works. An action that is still listed answers `.Unavailable`.

A handler that returns `bool` returns `true` when it used the event up, and then the caller does nothing more with it. The doc comment of each function names the upstream function and says when it is called.

| File | What it has to do |
|---|---|
| `text_tool` | the text tool's hover, its press, dragging out a width, `finish_new_text` |
| `text_editing` | `start_text_editing`, the caret, typing, input methods, submitting; the box handles of an edited text; `get_text_bindable_container_at`; `action_text` |
| `arrow_text` | texts at the ends of arrows, dragging a label along its arrow |
| `linear_tool` | drawing arrows and lines, the point editor, elbow segments, focus points, `action_shape` (finalize, line editor, polygon, pie slice, crop). `linear_editor_pointer_up` already hides the handles when more than the line is selected |
| `flowchart` | Cmd or Ctrl and arrows grow a chart, Alt and arrows walk it |
| `freedraw` | the pen, from `event.samples` |
| `draw_shape` | the tool that turns a sketch into a shape |
| `ellipse_arc` | pulling the sides of a pie slice |
| `bucket_fill` | filling, cycling the colour, the temporary eye dropper |
| `shape_switch` | `convert_element_types` |
| `action_arrange` | order, alignment, distribution, flipping |
| `action_group` | groups, select all, locks, frame actions |
| `action_edit` | delete, duplicate, copy and paste styles |
| `action_properties` | styles of the selection and of new elements |
| `action_toggles` | modes, panels, theme, background, clearing the canvas |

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

`elements` and `state` start the case. `wait` is how many milliseconds pass before the step, 0 if left out, and timers that fall due run first. `after` has one entry for each step, and each holds only what is different from the entry before it: changed properties by element id, `null` for one that was removed, the order of the elements, the watched state, and the lengths of the two stacks. It also has the `seeds` of new elements, since how rough a line looks decides where it is hit. An id in the state that never was in the scene, like that of a preview, is `unseen`.

| `do` | Fields |
|---|---|
| `down`, `move`, `up`, `cancel` | `x`, `y`, `button` (0 to 5), `device` (`mouse`, `pen`, `touch`), `id`, `mods`, `pressure`, `clicks` (2 for the second press of a double click), `buttons` where the presses before do not tell what is held |
| `wheel` | `x`, `y`, `dx`, `dy`, `mods`, `buttons` |
| `key` | `key`, `code`, `mods`, `up` for the release, `repeat` for a key that is held |
| `tool` | `tool`, `locked` |
| `action` | `name` |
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

A step may have `answers`: what the person and the system say while it runs (`Answers` in `oracle/editor/browser.ts`). In a case with `inWorld`, `after` has `out`: what was copied, written, asked and opened.

`mods` is any of `shift`, `ctrl` and `alt`, separated by spaces.

To record, set `EXCALIDRAW_APP` to a copy of upstream with its dependencies installed.

- **Scripts of our own.** `oracle/editor/suites/<suite>.ts` exports `cases`; `basics.ts` is the shortest and `random.ts` has seeded scenes and moves for long sessions. `bun --tsconfig-override=oracle/tsconfig.json oracle/editor/run.ts <suite>` plays them. `REPLAY_CASE` records only the cases with that in their name. `REPLAY_FROM=1000` and `REPLAY_TIMES=10` try other and more seeds; do not commit what that writes.
- **Upstream's own tests.** `run.ts --upstream move element/resize` runs those test files and writes down the events they fire, as `upstream-<name>.json`. A case ends where its test leaves the canvas.
- **Playing.** Add `test "<suite>" { provide { std.sys.SystemFs } { check_suite("<suite>")? } }` to the file of your part, as `replay_core_tests.blood` does. A case stops, without failing, at a step that needs a tool or an action that `is_tool_supported` or `is_available` says nobody has written, and says so in the output of a failing run. It goes on by itself once that changes.
- **A new kind of step** is a method that calls `Recorder.step` and an arm in `play` of `replay_tests.blood`. More state to watch is a line in `Recorder.state` and one in `state_json`; state to set, one in `patch_state`, which also takes `imageSizes` (the natural size of each image that has loaded) and `arcUnit`.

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
- **Accessibility.** `access()` lists every control with role, name, value, state and bounds, parents first. Tests find controls with `find(role, name)` and work them through `event`.

`theme.blood` and `icon_data.blood` are generated from upstream's SCSS and `icons.tsx` by `scripts/widget-theme.ts` and `scripts/widget-icons.ts`. Colors on controls come from `ui.theme`, never from literals. To see every widget, `WIDGET_GALLERY=<folder> blood test app/widget -k gallery` writes pictures; `WIDGET_BENCH=<file> blood test app/widget --release -k timing` writes timings.

## Oracle

`bun --tsconfig-override=oracle/tsconfig.json oracle/<suite>.ts` writes `app/<package>/fixtures/<suite>.json` through `oracle/fixture.ts`. Use its seeded `rng`; cover ordinary cases, edge cases, and a few hundred random ones. Keep each fixture under about 1 MB. Compare floats with a relative tolerance of 1e-9 unless upstream's result is exact, and say why when a looser one is needed.

## Commands

`blood check`, `blood lint`, `blood test app/<package>`, `blood build cutboard.main -o build/cutboard`.
