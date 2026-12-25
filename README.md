# Cutboard Native

A local, native whiteboard for Linux that runs Excalidraw's own TypeScript engine. The canvas and controls are drawn with GPUI in a Wayland window. Web pages embedded in a drawing appear inside the canvas, below the controls.

The window, the CLI and the MCP server connect to one process that owns the drawing, so you and your agents edit the same document with the same undo history. Drawings stay on your computer. Drawing and agent control need no account or API key.

This is an independent project. It is not made or endorsed by Excalidraw.

**Status:** in development, Linux only. It does not do everything Excalidraw does. [The parity ledger](docs/parity.md) lists what works, what is tested and what is missing.

I am rewriting the app in [Blood](https://github.com/anomalyco/blood) for Linux, Windows and macOS, on the [`blood-excalidraw-rewrite`](https://github.com/AksharP5/cutboard-native/tree/blood-excalidraw-rewrite) branch. It will replace the code described here.

## Build and run

Requires Bun 1.4.3 or newer, stable Rust, uv for reproducible font generation, and GPUI's Wayland/X11, fontconfig, and xkbcommon development libraries. The [CI Bun pin](.bun-version) includes the fix for Bun's `--tsconfig-override` error. Mermaid import uses the pinned Pele converter in an installed Chromium executable for its DOM APIs.

Interactive embeds additionally require Python 3 with PyGObject and Cairo, GTK 3, WebKitGTK 4.1, and XWayland. The browser helper uses an unmanaged, transparent X11 window with an empty input region; the drawing window stays on Wayland. The helper starts when supported content becomes visible.

```sh
git clone --recurse-submodules https://github.com/AksharP5/cutboard-native.git
cd cutboard-native
bun install --frozen-lockfile
bun run build
bun run scripts/install.ts
cutboard-native gui
```

`bun run build` leaves generated files untouched when their bytes are unchanged, so Cargo rebuilds only what changed. Font generation is skipped while its inputs and outputs match the last run recorded in `target/native-fonts.json`; delete that file to force it.

Open a specific drawing with `cutboard-native --file drawing.excalidraw gui`. A new file starts an empty drawing. An explicit file has its own engine socket; the default workspace uses `~/.local/share/cutboard-native/Untitled.excalidraw`.

Use **New drawing**, **New project**, or **Open project** from the menu. A project is a local folder; each page is a standard `.excalidraw` file. Click the drawing filename to browse its project and create pages. Switching drawings uses Save/Discard/Cancel and keeps the old window until the destination acknowledges its first connected frame. Explicit drawing files use Save or Ctrl+S; recovery checkpoints are separate from saved files. Projects and pages need no account, subscription, or network connection.

Agents use the same local files through `project_list`, `project_create`, and `page_create`:

```sh
cutboard-native project_create '{"path":"./Sketches"}'
cutboard-native page_create '{"path":"./Sketches/Ideas.excalidraw"}'
cutboard-native project_list '{"path":"./Sketches"}'
cutboard-native --file './Sketches/Ideas.excalidraw' gui --wait-ready
```

Creation refuses existing files, active unsaved owners, and recovery journals. These filesystem commands preserve the attached drawing and its history and cannot run inside a scene batch. Use `--file PAGE` to edit a page; CLI `open` imports content into the current drawing.

Save As also protects live owners and recovery drafts, even with `force`. Editable exports require a new destination; use Save with explicit `force` to replace a closed drawing after resolving its recovery data. Exports cannot replace the current drawing. Repeated PNG/SVG exports can replace their image output without changing the saved drawing or its Undo history.

Installation adds **Cutboard Native** to your desktop's application menu and associates `.excalidraw` files with it. Narrow windows keep additional tools in **More tools**.

Installation copies the native executable, exact Bun executable, dependencies and their declared patches, pinned upstream source, fonts, icons and browser helper into a read-only release under `$XDG_DATA_HOME/cutboard-native/releases`. The launcher names that exact release. Source edits and later installations leave existing releases intact. Reinstalling unchanged sources verifies and reuses the matching release instead of copying another. System GTK/WebKit and Chromium prerequisites still apply.

After a source update, run `bun run build` and `bun run scripts/install.ts`. New CLI, MCP and native connections check both engine content and the exact runtime location. If `ENGINE_OUTDATED` appears, finish pending edits and generation jobs, save through the existing owner, close its clients, then stop the engine identified by its PID/file/socket and reopen. Installation leaves document owners running, and transport failures never replay edits. Development commands through `bun run start` use the checkout runtime and launch whichever of `target/release` and `target/debug` was built most recently; set `CUTBOARD_BINARY` to choose one explicitly. Keep each drawing attached to one runtime.

Launcher failures show a silent desktop notification when the system notification service is available. Run `cutboard-native gui` in a terminal for full error details. Set `CUTBOARD_NO_NOTIFICATIONS=1` to suppress these notifications.

Press Q or choose **Lock tool** to keep drawing with the current tool. Unlock returns to your preferred selection tool. Agents use `set_tool_lock` with `{"locked":true}` or `{"locked":false}`; changing the lock does not add a drawing undo step.

Press H or E again to return from Hand or Eraser to your previous tool. Repeated A or 5 cycles arrow styles; repeated B cycles bucket-fill colors. These default changes leave existing elements and drawing undo unchanged.

Free draw accepts Wayland pen pressure and keeps a stroke captured when it crosses controls. One completed stroke is one Undo step. First-pen detection and constant/variable width follow the pinned Excalidraw behavior. Touchscreens support source pan/pinch navigation, Space-drag panning, free draw, laser and text-tool handoff. Double-tap text, long-press menus, tablet erasers/buttons and physical touchscreen/tablet acceptance remain open.

Arrow keys move a selection by one pixel, or five with Shift. With the grid enabled, arrows move by the grid size and Shift moves by one pixel. Connected arrows and labels move together; releasing the key repairs source attachment points without adding another Undo step.

Hover toolbar and inspector icons for their names and shortcuts, including numeric tool alternatives. Group and Ungroup appear in the inspector's Actions row when the current selection supports them.

Click the active pointer tool to switch to lasso. Press V to return to selection.

Ctrl+Alt+C copies the selected element's styles; Ctrl+Alt+V applies them to the selection in one Undo step. These shortcuts leave the system clipboard intact.

Select an elbow arrow to show its segment knobs. Drag a knob to fix that segment's route; double-click it to restore automatic routing. Ctrl bypasses grid snapping. Each completed drag or reset is one Undo step. Agents can inspect `ui.linearMidpoints` in `get_state` and use `canvas_input` with the same pointer gestures.

Drag a selected arrow's label to move it along a straight, curved or elbow path. The grab offset is preserved, grid snapping does not shift the label, and the endpoints stay bound. Agents can inspect `ui.arrowLabelDrag` for the label's source bounds and grab cursor, then use `canvas_input` through one persistent CLI or MCP connection. Each completed drag is one Undo step; Escape cancels it.

The font inspector shows three quick picks. Open **More fonts** to search the source font catalog. From the canvas, Shift+F opens it when using Text or selecting text. Hover or use the arrow keys to preview; Enter applies and Escape closes. Drag a font onto a quick pick to replace it, or drag picks to reorder them. The strip's context menu resets its choices. These preferences are shared across local drawings and stay outside drawing history.

Imported provider fonts keep their original family IDs and display using the bundled sans fallback. Press Alt+W to toggle automatic width for free text, including while editing it.

The opacity slider previews the drawing while you drag or hold a range key, including text being edited. Release commits one Undo step. Escape, loss of focus, or an intervening agent edit cancels the preview without restoring stale drawing content.

## Agent control

Every command accepts JSON and uses the same document as the native app. Use `--file` or `--socket` consistently to choose the document.

Socket discovery uses `$XDG_RUNTIME_DIR` when set. On Linux, a missing variable uses the current user's verified private `/run/user/<uid>` directory, so MCP clients with a restricted environment still find the GUI's engine. If that directory is unavailable or unsafe, discovery uses the app cache directory. `--socket` or `CUTBOARD_SOCKET` overrides discovery.

```sh
cutboard-native --file diagram.excalidraw commands
cutboard-native --file diagram.excalidraw create '{"elements":[{"type":"rectangle","id":"api","x":100,"y":100,"width":200,"height":100,"label":{"text":"API"}}]}'
cutboard-native --file diagram.excalidraw undo
cutboard-native --file diagram.excalidraw export '{"format":"png","path":"diagram.png"}'
```

`help METHOD` shows that command's schema. `call METHOD @edits.json` reads parameters from a file. Use `-` to read JSON from stdin. `batch` commits several commands atomically in one undo step. Optional `expectedRevision` rejects edits based on stale state. Mutating requests are never automatically retried.

`set_position '{"ids":["frame"],"property":"x","value":500}'` uses the numeric inspector's upstream movement rules. Frames carry their contents, groups retain their spacing, rotated elements use their displayed top-left corner, and active image cropping edits crop coordinates. Omit `ids` to use the current selection. A frame and its child cannot be positioned together. This is one undo step. `update_elements` remains a raw property patch. Advanced properties use shared transient UI state, `set_interface '{"inspectorOpen":true}'`. Group display coordinates are deferred while those controls are closed or hidden.

`set_dimension '{"ids":["shape"],"property":"width","value":200}'` uses the numeric inspector's upstream sizing rules. Rotated shapes keep their anchor, single images preserve aspect ratio, groups scale uniformly, labels reflow, and resized frames update membership. Active crop edits use source crop limits. Independent multi-selection sizes retain source rounding. Typed values round to two decimals; unchanged displayed values do nothing. Omit `ids` for the current selection. A frame and its child cannot be sized together. Non-finite source results reject atomically. This is one undo step; `update_elements` keeps its raw patch semantics.

For selection-based upstream actions, `run_action` also accepts `expectedSelection`, an array of element IDs. A changed selection rejects the action before it can affect a different target.

`paste` accepts clipboard text and scene coordinates. Multiline text stays in one element. Regular paste also supports SVG, Mermaid, and provider-link conversions. Use Ctrl+V for regular paste and Ctrl+Shift+V for plain paste, or pass `"plain":true` through the command. Conversion warnings appear in the app and in agent replies.

Spreadsheet paste opens chart choices. Use `chart_preview` and `chart_insert` with `"type":"bar"`, `"line"`, `"radar"`, or `"plaintext"`; eligibility follows upstream. `chart_close` cancels without changing the drawing. Pass the returned `dialogId` to reject stale choices and reuse a preview's `colorSeed` to keep its colors. Insertion is one undo step.

Image insertion follows upstream MIME correction, SVG normalization, raster resizing to a 1440-pixel longest edge, and the 4 MiB limit after resizing. `add_images '{"paths":["first.png","second.jpg"],"x":400,"y":300}'` lays out local images together in one undo step. Read `warnings` for failed files; valid images retain their order. Native multi-file drop, file paste, and image selection use the same command.

`preview_font` with `fontFamily` previews the current selection or owned text edit without changing saved content. Send `fontFamily:null` to discard, or commit with `run_action` and `changeFontFamily`. Keep the CLI RPC or MCP connection open while previewing.

`preview_opacity` takes a unique `previewId`, numeric `opacity` from 0 to 100, the current `expectedRevision`, and optional `expectedSelection`. Await each reply and use its returned revision for the next request. The preview appears in `get_state` layers and `ui.opacityPreview`; saved content, `get_scene`, defaults, dirty state and Undo stay unchanged. Send the same `previewId` with `opacity:null` to cancel, or commit once with guarded `run_action` and `changeOpacity`. Keep one RPC or MCP connection open throughout. Another edit invalidates the preview and makes a stale commit fail; disconnecting also clears it.

`get_font_picker` returns scene-used fonts first, available fonts, and the three quick picks; optional `query` filters names. Internal and fallback fonts stay hidden, and deprecated fonts appear when used in the drawing. `set_font_top_picks '{"fontFamilies":[7,6,8]}'` sets the shared strip order; `[]` resets it. This changes no drawing content, current font, active preview, text lease or Undo step. Both commands are available through CLI and MCP.

During an owned text edit, committed formatting creates an undo boundary while typing continues. A compound `set_style` is one boundary. Cancel discards typing since the latest formatting boundary, or the whole edit when no formatting was committed. Another client must finish the lease with `takeover:true` before editing it.

Use `cutboard-native --file diagram.excalidraw rpc` for gestures or text edits that span requests. It keeps one connection open and reads one JSON object per line from stdin:

```json
{"id":"begin","method":"begin_text_edit","params":{"id":"text-element"}}
```

Each stdout line is `{"id":...,"result":...}` or `{"id":...,"error":{"code":...,"message":...}}`. Read the returned `sessionId`, then send `update_text` and `finish_text_edit` through that same process. Pointer down/move/up also share ownership there. One-shot invocations close their connection after each command, which finalizes owned text and gestures.

`canvas_input` exposes drawing gestures through both CLI and MCP. Pass `{"event":{"type":"pointer","phase":"down","x":400,"y":300}}`, followed by pointer `move` and `up` events on the same connection. Coordinates default to scene space; `coordinateSpace:"viewport"` uses canvas-local logical pixels and the engine's current zoom/pan. Keyboard events use `{"event":{"type":"key","key":"a"}}`; scroll events use `{"event":{"type":"scroll","deltaY":100}}`. These call the same editor handlers as the native canvas. Keep gestures on one RPC or MCP connection, and await dependent replies. Keyboard Undo respects pending drawing gestures; the semantic `undo` command resolves the gesture before applying history.

Raw contacts add `pointerType:"pen"` or `pointerType:"touch"`, optional `pressure` from 0 to 1, and a fresh nonnegative safe-integer `pointerId` for each contact. Touch requires an ID. Keep the ID and pointer type on every move, release and cancellation; new IDs increase within a connection across both devices. Send native contacts in canvas-local viewport coordinates. Multiple contacts retain their arrival order, and replies include the authoritative `viewport:{zoom,scrollX,scrollY}`. Stale contact events have no effect. `phase:"cancel"` follows source device cancellation; for freehand it finalizes at the supplied terminal sample. `cancel_gesture` explicitly rolls the edit back while retaining the current viewport. Disconnect cleanup finalizes at the original down sample.

During an owned free draw stroke, `{"event":{"type":"pointer_moves","moves":[{"x":410,"y":310,"pressure":0.5},{"x":420,"y":305,"pressure":0.7}]}}` processes up to 64 ordered moves with one presentation update. Raw pen/touch chunks can alternate captured contact IDs; include each move's `pointerId`, `pointerType` and coordinate space. Each move retains its coordinates, pressure, timestamp and modifiers. Send ordinary pointer `up` events afterward. The native app batches pending moves automatically, preserving every sample and command boundary.

Requests can finish out of order; match replies by ID and await dependent results before sending the next edit. A pending `asset_search` can be interrupted by `asset_cancel` through the same process. Malformed lines return `INVALID_REQUEST` with a null ID and leave later lines usable. EOF waits for accepted requests before closing; a terminated process releases its interaction through normal engine cleanup. Transport failures return `CONNECTION_ERROR` without replaying requests.

For MCP, configure a stdio server whose executable is the installed launcher, `~/.local/bin/cutboard-native` expanded to an absolute path, with arguments:

```json
["--file", "/absolute/path/to/diagram.excalidraw", "mcp"]
```

MCP tool schemas come from the running engine's command manifest. CLI and MCP capabilities cannot silently drift into separate implementations. PNG export and browser screenshots return images to MCP clients.

## Interactive embeds

Approved provider links and saved generated HTML use upstream iframe permissions, canvas geometry, rounding and video scaling. Activate content with a center click or double-click. Clicking outside returns input to the canvas. Navigation, form input and playback stay outside drawing history. Moving content offscreen retains its page.

Saved generation states display upstream's pending and error pages. Pending content shows the source progress indicator and blocks interaction. Agents can supply generated HTML through the generation commands below.

Open the drawing's native window before controlling its browser through CLI or MCP:

```sh
cutboard-native --file diagram.excalidraw get_embeds
cutboard-native --file diagram.excalidraw set_active_embed '{"id":"embed-id"}'
cutboard-native --file diagram.excalidraw embed_browser '{"id":"embed-id","operation":"inspect"}'
cutboard-native --file diagram.excalidraw embed_browser '{"id":"embed-id","operation":"pointer","input":{"phase":"down","x":450,"y":350}}'
cutboard-native --file diagram.excalidraw embed_browser '{"id":"embed-id","operation":"pointer","input":{"phase":"up","x":450,"y":350}}'
cutboard-native --file diagram.excalidraw embed_browser '{"id":"embed-id","operation":"ime","input":{"action":"commit","text":"日本語😀"}}'
cutboard-native --file diagram.excalidraw embed_browser '{"id":"embed-id","operation":"screenshot"}'
```

Input coordinates are browser viewport CSS pixels. `inspect` returns viewport dimensions, the fullscreen iframe id and embedded-page bounds. `inspect` and `screenshot` also work on inactive or pending content, so your agent can review a stream without activating it. Input still requires an active, interactive embed. Await each input result before dependent input. Screenshots contain the live browser layer; normal SVG/PNG drawing exports retain upstream's embed placeholders. Disconnects and timeouts never replay browser input.

Browser commands continue when the window is on another workspace and painting is suspended. Opening another native window for the same document transfers agent browser control to that window. Other documents keep their own browser host.

Embedded downloads wait for a destination. Open **Downloads** in the app and choose **Save** or **Cancel**, or use the same transfers through CLI/MCP:

```sh
cutboard-native --file diagram.excalidraw browser_download '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_download '{"action":"save","downloadId":"download-id","path":"./report.csv"}'
cutboard-native --file diagram.excalidraw browser_download '{"action":"cancel","downloadId":"download-id"}'
```

Paths are relative to the agent's working directory. The first destination decision wins; cancellation can also stop an active transfer. Downloads write to private temporary storage beside the destination and publish the completed file without replacing an existing path. A collision leaves the existing file intact. No file is written to your default Downloads folder automatically. Transfers remain available after their iframe is deleted, until the browser helper closes or restarts. The helper retains at most 16 active and 64 completed, failed or cancelled records. Browser commands never retry an unknown outcome; inspect the list after a disconnect. Downloads do not change the drawing or its undo history.

After a browser failure, use **Restart browser** in the app, or call `embed_browser '{"id":"embed-id","operation":"restart"}'`. Restart can target inactive or pending content and requires embedded content to be visible. It recreates all embedded pages, clearing their form/media state while preserving the drawing and undo. It never replays interrupted input. The reply confirms the new local host has loaded and applied the current canvas plans; remote pages may still be loading. Activate the desired embed before sending further input.

Focus an editable field before using `ime`. It supports `preedit` with `text` and a UTF16 `cursor`, `commit` with `text`, `cancel`, `unmark`, and `delete` with UTF16 `offset` and `count` relative to the cursor. Cancel removes the draft; unmark preserves it. Invalid surrogate boundaries and unsupported cursor-only preedit changes return errors. Native text composition uses GPUI's input handler and the same WebKit context.

After navigation or an input-purpose change, surrounding-text reads wait for fresh information from WebKit. If field values are identical, WebKit can omit that update; cached-offset deletion returns `NOT_READY` until a real text or selection change. Direct commit/preedit still use the actual focused page selection. The app does not reuse the previous page's text. Complete surrounding-text support remains open.

Use **Enter fullscreen** on a completed generated page, its own fullscreen control, or `embed_browser '{"id":"embed-id","operation":"fullscreen","input":{"enabled":true}}'`. Escape or **Exit fullscreen** restores the canvas and the window’s prior fullscreen state. Pass `enabled:false` to exit through CLI/MCP. Fullscreen uses the actual browser API and leaves drawing content and undo unchanged. Recheck `inspect` after the viewport changes before sending coordinates. On the measured WebKit runtime, exit page fullscreen before using a video’s own fullscreen control; a nested fullscreen request is rejected by WebKit.

Browser audio starts muted. Choose **Enable browser audio** or **Mute browser audio** in the app menu, or use CLI/MCP:

```sh
cutboard-native --file diagram.excalidraw browser_audio '{}'
cutboard-native --file diagram.excalidraw browser_audio '{"muted":false}'
cutboard-native --file diagram.excalidraw browser_audio '{"muted":true}'
```

The response contains `muted` and `playingAudio`. Playback can be active while output is muted. This control affects every embed and retained browser page in the attached native window. New pages inherit the current mute setting. It changes no drawing content or history, and browser restart always restores mute. After a timeout or disconnect, query the current state before choosing another change.

The browser host retains page dialogs for native controls and CLI/MCP responses:

```sh
cutboard-native --file diagram.excalidraw browser_dialog '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_dialog '{"action":"respond","dialogId":"dialog-uuid","accept":true,"text":"My response"}'
```

An accepted prompt requires `text`, including an empty string. Cancelled prompts omit it. Alerts require `accept:true` without text; confirmations omit text. For `before_unload`, `accept:true` means Leave and `false` means Stay. Each record identifies its owning page with `popupId`, or null for the canvas browser. Responses target a live dialog UUID; the first valid response wins. After a timeout or disconnect, list current dialogs before deciding what to send. Responses never replay automatically or change drawing history. If an agent answers while you are editing a native prompt, the app keeps your changed text in memory for Copy or Discard.

Excalidraw's source iframe sandbox remains unchanged and excludes `allow-modals`, so ordinary canvas iframe calls to alert, confirm and prompt stay suppressed. Its existing permission for escaped popups lets related pages show dialogs without widening iframe permissions.

Content can open related browser pages inside the app. Use **Canvas** to return to the drawing without closing them, **Pages** to switch, and **Close** to request closure. From the canvas, **Browser pages** in the menu reopens retained pages. The header shows the page's title and URI. CLI and MCP control the same pages:

~~~sh
cutboard-native --file diagram.excalidraw browser_popup '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_popup '{"action":"select","popupId":"page-uuid"}'
cutboard-native --file diagram.excalidraw embed_browser '{"popupId":"page-uuid","operation":"inspect"}'
cutboard-native --file diagram.excalidraw embed_browser '{"popupId":"page-uuid","operation":"screenshot"}'
cutboard-native --file diagram.excalidraw embed_browser '{"popupId":"page-uuid","operation":"ime","input":{"action":"commit","text":"日本語𝄞"}}'
cutboard-native --file diagram.excalidraw browser_popup '{"action":"select","popupId":null}'
cutboard-native --file diagram.excalidraw browser_popup '{"action":"close","popupId":"page-uuid"}'
~~~

Use exactly one of canvas `id` or browser `popupId` with `embed_browser`. Popup pointer, key, scroll and IME input require that exact page to be selected; canvas input requires returning to the canvas. Click an editable field before IME input. Explicit inspect/screenshot can read any retained page without selecting it. Coordinates use that target's CSS viewport; recheck after resizing or navigation. Queued input with an obsolete page, presentation or viewport is rejected.

At most eight child pages are retained. Records include `sourcePopupId`, the originating browser page or null for the canvas; this is independent of JavaScript's opener/noopener policy. `ready` means presentable and does not promise completed network loading. Related pages retain their real opener, form POST and document state, including after their source iframe is deleted. Returning to the canvas keeps them alive. Closing can produce a `before_unload` dialog; Stay preserves the page. All browser pages disappear on helper restart or application exit, without changing the drawing or its undo history.

The page list also returns `lastNotice`, either null or the latest `{popupId,code,message}` diagnostic. It can report failed navigation or unsupported page controls, including for an inactive or closed page. It is retained until another notice or browser restart, and does not describe the success of your latest command or the current loading status.

Pages can request local files. The native request waits while you are editing another form; **Choose files** opens the system picker, and **Cancel** declines the request. CLI and MCP answer the same pending choice:

```sh
cutboard-native --file diagram.excalidraw browser_file_chooser '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_file_chooser '{"action":"select","chooserId":"chooser-uuid","paths":["./photo.png"]}'
cutboard-native --file diagram.excalidraw browser_file_chooser '{"action":"cancel","chooserId":"chooser-uuid"}'
```

Selected files become available to the page, which can upload them. Paths resolve relative to the caller. Invalid paths or an invalid file count leave the request pending; the first valid native or agent decision wins. The response `submitted:true` confirms delivery to WebKit, rather than promising an upload: the page can navigate or remove its input. After a disconnect, list current requests before choosing another action. File choices never replay automatically or change drawing history. No file is chosen by default.

The list exposes pending IDs, owning `popupId` (null for canvas content), multiple-file mode and requested MIME types (null when absent); it omits previous filesystem selections and file bytes. It also projects the same global `lastNotice` as the page list. MIME types are advisory because the GPUI picker does not expose filters. Folder selection and richer browser picker features remain open.

Web dropdowns use a native options list. Arrow keys, Home/End and typing move the local highlight; Enter, Choose or clicking a row submits that exact native item. Escape or Cancel closes without previewing or selecting. Existing native forms keep their drafts while a request waits. CLI and MCP share those menus:

```sh
cutboard-native --file diagram.excalidraw browser_option_menu '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_option_menu '{"action":"select","menuId":"menu-uuid","index":3}'
cutboard-native --file diagram.excalidraw browser_option_menu '{"action":"cancel","menuId":"menu-uuid"}'
```

Use each item's returned native `index`; group labels count as rows, and duplicate labels can represent different values. Disabled items and group labels cannot be chosen. The list preserves labels, tooltips and native grouping/selection flags, with at most 4096 items and 256 KiB of text per menu. Invalid decisions leave the menu pending; the first valid decision wins. `submitted:true` confirms native listener activation, not the page's final value. Resolved, removed or replaced menus expire, and decisions never replay across a disconnect. These operations do not change drawing history. Multi-select listboxes stay inside the web page.

Web color fields share a native picker with CLI and MCP. Changes preview immediately; **Choose** finishes, while **Cancel** asks WebKit to restore the original color. Existing native forms keep their drafts while the picker waits:

```sh
cutboard-native --file diagram.excalidraw browser_color_chooser '{"action":"list"}'
cutboard-native --file diagram.excalidraw browser_color_chooser '{"action":"set","chooserId":"chooser-uuid","rgba":[0.2,0.4,0.8,1]}'
cutboard-native --file diagram.excalidraw browser_color_chooser '{"action":"finish","chooserId":"chooser-uuid"}'
cutboard-native --file diagram.excalidraw browser_color_chooser '{"action":"cancel","chooserId":"chooser-uuid"}'
```

RGBA channels are finite numbers from 0 to 1. `set` previews without closing; `finish` optionally accepts a final `rgba`, and omitting it preserves native precision. The list identifies the owning `popupId`, or null for canvas content. The first valid terminal decision wins; expired IDs reject and decisions never replay automatically. These controls do not change drawing history. HTML fields may serialize fewer channels than the native request exposes. WebKitGTK 2.54.1 has an open lifecycle issue: after a custom picker finishes or cancels, reopening the same field may require a second click, or an ordinary page-focus change first. No synthetic page interaction is applied to hide it.

Fullscreen video uses a helper-only WebKit workaround that keeps invisible videos decoding; the cost of many offscreen videos remains unmeasured. Related-page fullscreen, context menus and printing report explicit unsupported notices. Exact IME candidate placement, arbitrary marked selections, physical desktop input, platform clipboard integration and acceptance against external providers remain open in [the parity ledger](docs/parity.md).

## Generate interactive pages

Select shapes and choose **Magic frame** from More tools to wrap them and create a pending output. With no eligible selection, the tool draws a magic frame. Select a nonempty magic frame and choose **Convert to code** to create a pending output. Your agent can claim that job through MCP or CLI RPC. The canvas shows streamed content while it waits. **Cancel** interrupts it; **Copy source** copies a completed page. A model is not invoked automatically.

An agent can turn a nonempty magic frame into an HTML page inside the drawing. The commands invoke upstream's generation flow without calling an external provider. Your agent supplies the HTML using its existing model or tools.

Use one persistent MCP connection, or start `cutboard-native --file diagram.excalidraw rpc` and send:

```json
{"id":"begin","method":"generation_begin","params":{"frameId":"magic-frame-id"}}
```

Call `select_magicframe_tool` through the same persistent connection to use the selection-based toolbar workflow. It wraps eligible unframed selections or reuses a single selected magic frame; empty, frame or frame-member selections enter drawing mode. Wrapping, membership and output form one undo step.

The generation reply contains `jobId`, the new pending `iframe`, the source `frame`, and its `children`. Read that context, then use the returned job ID through the same connection. Await each reply:

```json
{"id":"partial","method":"generation_partial","params":{"jobId":"returned-job-id","html":"<!DOCTYPE html><html><body>"}}
{"id":"finish","method":"generation_finish","params":{"jobId":"returned-job-id","result":{"status":"done","html":"<!DOCTYPE html><html><body><button>Run</button></body></html>"}}}
```

Partial output uses cumulative HTML snapshots that append to the accepted prefix. It stays transient; successful completion saves the HTML on the iframe. To report a provider failure, finish with `result:{"status":"error","message":"Provider unavailable"}`. `generation_cancel` with the job ID records an interrupted result instead.

`get_generations` lists pending jobs and whether your connection owns each one. `generation_claim` explicitly transfers a job to your persistent connection, allowing your agent to continue a job started elsewhere. The former owner's disconnect cannot cancel a claimed job. Otherwise, closing the owner connection interrupts its pending jobs. A one-shot `generation_begin` therefore cannot keep a job alive for later commands.

## Find and reuse images

Open **Assets** to find a logo, preview a result, and place it on the canvas. Add context to distinguish namesakes. **Agent research** uses an installed, authenticated Codex CLI to find existing public logos or images; it does not generate images or require a new API key. Ordinary logo discovery uses curated public indexes. Network searches are optional, and local drawings remain local.

Press Down from the search field or Tab into the results, use arrows/Page Up/Page Down/Home/End to choose an asset, and press Enter to insert it. Escape returns to the canvas. Reopening Assets restores the query field without clearing your search. Insertion is one Undo step.

The same flow is available through CLI and MCP:

```sh
cutboard-native --file diagram.excalidraw asset_search '{"query":"Hermes","context":"Nous Research autonomous coding agent","kind":"logo"}'
cutboard-native --file diagram.excalidraw asset_search '{"query":"Hermes Agent official logo","kind":"logo","research":true,"jobId":"find-hermes"}'
cutboard-native --file diagram.excalidraw asset_cancel '{"jobId":"find-hermes"}'
cutboard-native --file diagram.excalidraw asset_import '{"path":"./assets/agent-result.png","title":"Agent result","x":100,"y":100,"width":320}'
cutboard-native --file diagram.excalidraw asset_list
```

Import a chosen remote candidate with its `assetUrl`, `sourcePageUrl`, `title`, `entity`, `sourceKind`, and `rationale`. Retain `license`, `licenseUrl`, and `svgColor` when returned. Also forward `kind` and `query` from the search request. Use `"kind":"logo"` for logos so transparent raster margins are trimmed; imports default to `"image"`. Search `context` is request-only and is not stored in asset provenance.

Add `x`, `y`, and optional `width` for placement. You can put these fields and the chosen candidate in a JSON file and run `asset_import @chosen-logo.json`. `asset_import` saves and places it in one document undo step. `asset_place` reuses a saved `id` without downloading again, and Undo leaves the saved catalog entry intact. Local files need `path` and `title`. Your external agent can import images it generated through the same local-file command.

Reusable originals, small PNG previews, and provenance live under `$XDG_DATA_HOME/cutboard-native/assets` (default `~/.local/share`). Imported drawings embed image bytes and provenance, so they continue working without the source website. Inspect candidate previews and identity evidence before use; failed previews are reported in `warnings`. A client can supply `jobId` before research and cancel it from another request. Searches/downloads run outside the document mutation queue.

## Shared library

Library items are saved independently of drawings and are available across open documents. Add a selection, import or export an `.excalidrawlib` file, and insert several items together. Adding, removing, or importing library items leaves the drawing and its undo history unchanged. Inserting items is one undoable drawing edit.

```sh
cutboard-native --file diagram.excalidraw library_add '{"ids":["api"],"name":"API block"}'
cutboard-native --file diagram.excalidraw library_get
cutboard-native --file diagram.excalidraw library_insert '{"ids":["first-item-id","second-item-id"],"x":400,"y":200}'
```

Use item IDs returned by `library_get`. The private library lives at `$XDG_DATA_HOME/cutboard-native/library/library.excalidrawlib`. Existing drawing-embedded libraries migrate automatically, and updates appear in other open documents.

## Preferences

Theme and default drawing styles persist across drawings in the private `$XDG_DATA_HOME/cutboard-native/preferences/app-state.json` file. Open drawings share preference changes. Preferences do not change drawing content or add undo steps; errors remain visible while the drawing stays usable.

Choose a language from the app menu, or run `get_locales` and `set_language '{"code":"fr-FR"}'` through CLI or MCP. Available languages and translations come from pinned Excalidraw. The preference applies across documents and persists separately from scene data. Some native-only labels retain an English fallback; complete localization and RTL layout acceptance remain tracked in [the parity ledger](docs/parity.md).

## Upstream updates

Excalidraw is pinned as a pristine submodule. Source aliases point directly to its element engine, renderer, and file handling. The native code implements platform integration and editor interactions.

```sh
bun run scripts/upstream.ts check
bun run scripts/upstream.ts update origin/master
```

The update command reports changed native-facing upstream files, checks the supported tool inventory, and runs compatibility tests. Failures restore the previous pin and completed generated outputs; incomplete generation or later edits are preserved and reported for review. `bun run assets:generate --check` verifies toolbar rows, icons, fonts and browser assets without rewriting them; CI runs this check. Review native interaction and visual changes before committing a new pin. An upstream React interaction change still needs a corresponding native implementation and acceptance check.

Use `bun run start`, `bun run engine`, and `bun run test` in the checkout. These scripts give Bun the checkout's source aliases after Excalidraw moved to package exports. Installed launchers and engine processes use the config from their own release directory.

## Verification

Vector image pixel comparisons require `rsvg-convert` from librsvg. CI installs it alongside the browser test dependencies.

```sh
bun run test
bun run typecheck
cargo test
cargo build --release
CUTBOARD_VERIFY_BUILT_RELEASE=1 bun run test tests/installed-runtime.test.ts
```

With a working GPU backend, run `cargo test native_rotated_text_gpu_pixels_match_editing_layer_order -- --ignored` for pixel readback. Set `CUTBOARD_CAPTURE_DIR` to save its before/after PNGs. Ordinary native tests exercise layout and input without requiring a GPU.

Source drawing feedback has separate GPU checks: run `cargo test native_source_sketch_gpu -- --ignored` and `cargo test native_cursor_hint_gpu -- --ignored` in separate processes. They verify live autoshape transparency, completed pixels, and source cursor icons in both themes. CI runs both cases.

The test root is limited to this project's tests. Excalidraw's own browser tests require its separate Vitest/browser setup and are not silently run under Bun.

The built-release check stages a private runtime and verifies its actual bundled CLI and MCP share one engine, native runtime identity, locale, saved drawing, PNG export and owner shutdown. It runs after the native release build in CI; ordinary source-only tests skip it.

Measure command execution with `bun --tsconfig-override=tsconfig.json scripts/benchmark.ts --commands 1000 5000`. Use `--pipeline` instead to include source snapshots and subscription encoding after revision changes, with each stage reported separately. These in-memory runs exclude RPC and native painting. For the native merge/copy/preparation workload, generate a source fixture and run the ignored component benchmark:

```sh
bun --tsconfig-override=tsconfig.json scripts/benchmark-native.ts /tmp/cutboard-native-fixtures.json
CUTBOARD_NATIVE_BENCHMARK_FIXTURE=/tmp/cutboard-native-fixtures.json CARGO_PROFILE_TEST_OPT_LEVEL=2 cargo test benchmark_unchanged_drawing_updates -- --ignored --nocapture
rm /tmp/cutboard-native-fixtures.json
```

This native benchmark sends full UI records and excludes decoding, IPC, GPUI layout and painting. See the parity ledger for measured results and remaining performance work. Temporary packaged test runtimes are removed after their owners stop; retained verification receipts do not require keeping their build directories.

## Local state

The engine listens on a user-owned Unix socket in a directory with mode `0700`; socket and lock files use `0600`. It detects duplicate engine owners and external file changes. Save is atomic and refuses unexpected overwrites. Explicit drawings need Save; the default untitled workspace autosaves.

If an engine crash or an agent takeover interrupts native text editing, unconfirmed text appears in **Recover text**. **Keep as new text** creates a separate, undoable copy; **Later** retains the draft for that drawing. Draft journals use `$XDG_STATE_HOME/cutboard-native/text-drafts` (default `~/.local/state`) with private permissions. Recovery does not automatically replay edits or overwrite another client's text. If a draft cannot be saved on disk, closing or switching drawings is blocked until it is kept or discarded.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, what to run and where new work should go. Report security problems [in private](SECURITY.md).

## License

[MIT](LICENSE) for the project's own code. Code and assets from other projects keep their licenses, which [the third-party notices](THIRD_PARTY_NOTICES.md) list.
