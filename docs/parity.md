# Excalidraw parity ledger

Cutboard Native does **not** have full Excalidraw feature parity. It has a native GPUI window, a shared document engine, and working CLI/MCP commands. The user clarified on 2026-10-20 that this is a local application: multiplayer, hosted sharing, and a browser embedding API are outside the requested scope. Public asset discovery remains authorized. The unchecked local editor work below remains part of the requested outcome. There is no justified completion percentage.

Baseline: Excalidraw submodule commit `a3fdf471eefc6552b64736427ba3e00535b9cdc4`, audited on 2026-10-20. [The action registry](../upstream/excalidraw/packages/excalidraw/actions/types.ts) declares 101 actions. [ToolType](../upstream/excalidraw/packages/excalidraw/types.ts) declares 19 tools. These inventories are a starting point; gestures, clipboard formats, accessibility, persistence, and hosted behavior also need coverage.

`OPEN` means missing, observably different, or not yet verified. `Verified subset` means only the named tests establish the named behavior. A category closes only when its native interaction, file result, undo behavior, and corresponding agent commands pass the same acceptance scenario against the pinned upstream editor. Passing headless tests cannot close native interaction or visual work.

## Evidence already present

- [Engine tests](../tests/engine.test.ts) cover atomic create and batch rollback, shared revisions, one bound-arrow movement case, one pointer drag undo case, basic text command history, duplicate binding remapping, extension-field preservation, file conflicts, schema discovery, and socket permissions.
- [Adapter tests](../tests/upstream.test.ts) cover native font measurement, vector text output, bound-label layer invalidation, frame clipping, image pixels, JSON/SVG/PNG editable metadata round trips, extension fields, and a legacy library migration. They do not compare native screenshots with browser screenshots.
- [Agent tests](../tests/agent.test.ts) run real CLI processes and an MCP stdio client against one daemon. They cover simultaneous startup, shared edits, batch rollback and undo, saved files, caller-relative export paths, manifest/schema agreement, PNG image responses, malformed parameters, and wrong-document rejection.
- [Action matrix tests](../tests/action-matrix.test.ts) exercise representative effects for every advertised local action, including property/history changes, clipboard/file artifacts, frame/text/linear/crop state, navigation, and native interface flags. They compare contextual action eligibility and pinned source context-menu composition. State flags alone do not prove that the corresponding native panel or platform operation works.
- [Native text tests](../src/text_input.rs) cover UTF16/surrogate ranges, combining characters, ZWJ navigation, newline normalization, relative composition selection, wrap affinity, aligned caret/hit coordinates, and actual GPUI font advances against 19 canonical probes across nine upstream font families. [Text adapter tests](../tests/text.test.ts) compare the reproduced ASCII word-shaping regression with real Chromium and vector fill/stroke output. Platform IME, RTL editing, and assistive-technology behavior still need acceptance.
- [Native interaction tests](../src/native_tests.rs) run the actual Editor, IPC, real engine and native fonts through GPUI's event tree: drawing, multiline text, clipboard, history, concurrent agent changes, saved asset previews/insertion, PNG clipboard insertion, and queued-edit close/discard behavior. Ordinary tests construct native scenes without GPU readback. The explicit `native_rotated_text_gpu_pixels_match_editing_layer_order` test additionally uses GPUI's GPU renderer at 2x scale and verifies that editing glyphs paint over an opaque overlapping shape. These do not establish real Wayland input, compositor pixels, OS dialogs, or AT-SPI correctness.
- [Asset tests](../tests/assets.test.ts) cover validated image bytes, vector preservation, PNG previews, private reusable storage, provenance, contextual namesake rejection, cancellation, and real CLI import/place/undo. Two actual document daemons sharing an isolated catalog verify a fingerprint update through an incremental subscription, with empty scene/layer changes and no added undo or dirty state. An actual public OpenAI logo and authenticated Codex research for the official Hermes Agent assets were also downloaded and decoded during acceptance. Repeating public research depends on network access and the user's Codex login.
- [Library tests](../tests/library.test.ts) cover independent persistence, canonical export/import, bound text/arrows/groups, multi-item source-grid preparation, image file-ID collisions, concurrent writer processes, legacy migration receipts, and two actual daemons sharing changes without scene history. [Locale tests](../tests/locale.test.ts) cover pinned language eligibility, actual source translations/action labels, English fallbacks, private preference persistence, watcher initialization, and language changes across actual daemons without dirtying drawings or consuming undo.
- The document and renderer use pinned upstream constructors, binding helpers, restoration, serialization, fonts, and rendering. [History](../engine/history.ts) uses upstream Store/HistoryDelta with native file/extension deltas. [Pointer orchestration](../engine/document.ts) remains a native host of selected source controllers. Importing upstream helpers does not establish complete interaction parity.

## Release blockers

These are acceptance requirements, not a list of cosmetic differences. Native UI references below point to [src/main.rs](../src/main.rs), input behavior to [src/text_input.rs](../src/text_input.rs), and transport behavior to [src/ipc.rs](../src/ipc.rs).

### P0-1. Correct document ownership and recovery: OPEN

The CLI and native startup now share daemon discovery and validate document identity. Native subscription/reconnection also checks the document identity. Explicit import and Save As preserve the daemon's original file/socket identity; the engine imports into the owned scene and saves other paths as copies. CLI tests now cover local `file:` associations with spaces, exact document launch arguments, and rejection of remote/query/fragment/mismatched URLs. Multiple real windows, crash recovery, and installed launcher behavior still require acceptance.

Native recovery tests now reproduce an agent takeover before snapshot delivery and an actual engine crash followed by reconnection. Unacknowledged local text remains in a private journal and can be edited, deferred, reloaded, kept as a separate copy in one undo step, or explicitly discarded. Canonical agent text remains intact. Journaling failures keep the draft in memory and guard window/document transitions; platform shutdown and disk-failure lifecycle acceptance remain open.

Acceptance: open two different files through the installed launcher and CLI, keep both windows open, edit each through MCP, and confirm that only the intended file/window changes. Reconnect after engine exit without replaying a mutation. Restart after a crash and recover the last saved document. Verify stale socket and startup-lock handling without modifying another document or a shared directory.

### P0-2. Native controls must call implemented commands: OPEN

Clipboard, image, library, asset, text-session, and native interface commands now appear in [commandSchemas](../engine/protocol.ts). The inspector also invokes dynamically registered upstream actions. Its full action host and every visible control still require acceptance; registration alone does not prove that a source action changes the intended state.

Acceptance: activate every visible button and documented shortcut in a real window, including image insertion and system clipboard operations. Record the resulting scene and confirm that no method is missing. Repeat each document-changing action through CLI and MCP. Maintain this contract check when adding controls.

### P0-3. Honest save state and no discarded edits: OPEN

The native status now follows dirty/error state, and save/discard/cancel plus recovery flows exist. Recovery tests cover unsaved committed scenes and external-file conflicts; native event tests cover queued edits during close and shared-document discard. Engine and native tests verify that switching tools commits the last typed text once, cancels a pending editor handoff, and retains text-session ownership. Real window-manager closure, picker cancellation, write failure, and multiple-file recovery still need acceptance.

The native [text draft journal](../src/text_drafts.rs) preserves uncertain local text separately from the scene under `$XDG_STATE_HOME/cutboard-native/text-drafts`. It retains document/session identity, source position/style, and exact text in private atomic files. Recovery requires an explicit keep-as-new-text or discard choice; journal contents never authorize mutation replay or overwriting an agent's edit. A RAM-only draft can be discarded when no journal exists. If an older journal still exists and cannot be safely removed, discard retains both the newer local draft and the error. Crash/takeover tests cover interrupted native edits; platform shutdown and broader disk-failure lifecycle acceptance remain open.

Acceptance: modify an explicit file without saving, then open another file or close the window. Save, discard, and cancel must behave as stated. A write permission failure or external-file conflict must leave the original file and unsaved scene recoverable. The status must reflect `snapshot.dirty` and actual successful persistence. Verify editable PNG/SVG import followed by Save cannot accidentally replace the source image with JSON.

## Editor work

### E01. Drawing tools and tool state: OPEN

The generated toolbar and protocol now enumerate all 19 upstream tool identifiers. Lasso selection, shape recognition, bucket fill, sticky-note creation, and tool finalization/locking have implementations. This does not establish all tool gestures, previews, default dimensions, cancellation, or hosted generation behavior; magic-frame and embed behavior need a deliberate local interpretation.

Acceptance: draw each of the 19 [upstream tools](../upstream/excalidraw/packages/excalidraw/types.ts), including negative-direction drags, click creation, Shift constraints, cancellation, and repeated drawing with tool lock on/off. Compare the scene and visible feedback. See [App.drawshape](../upstream/excalidraw/packages/excalidraw/components/App.drawshape.ts), [App.toolDrag](../upstream/excalidraw/packages/excalidraw/components/App.toolDrag.ts), and [App.bucketFill](../upstream/excalidraw/packages/excalidraw/components/App.bucketFill.ts).

### E02. Selection, groups, handles, and transforms: OPEN

Verified subset: seven [selection tests](../tests/selection.test.ts) exercise the pinned source marquee controller and selection helpers: rotated/frame-clipped containment, contain/overlap lasso modes, Ctrl+Alt temporary lasso, live marquee/Alt-lasso transitions with retained vertices, line-editor point selection, explicit lasso drag/resize with separate undo steps, and grouped common-bounds dragging. [Engine tests](../tests/engine.test.ts) additionally cover nested group entry/exit, overlapping-element Alt cycling/duplication, and selected multi-element transforms. These establish the named host scenarios, not complete selection parity.

The actual Editor/IPC [native test](../src/native_tests.rs) `native_temporary_lasso_retains_queued_corners_and_never_duplicates_the_pressed_shape` queues a 128-move lasso outline after an Alt transition, verifies both enclosed shapes remain selected, then checks Ctrl+Alt lasso over an existing shape without changing scene content. It uses GPUI's test event tree; physical Wayland input and matching browser/native selection pixels remain unverified. [The focused audit regression](../tests/selection-audit.test.ts) additionally exercises ordinary-selection dragging through empty common bounds. Broader rotated feedback, all handles/modifiers, flipping, frame membership, and nested/mixed selections remain open.

Acceptance: transform nested groups, rotated shapes, images, bound labels, and multi-selections using every upstream handle and modifier. Verify bindings and frame membership after crossing/flipping bounds. Compare the visible selection and exact resulting geometry with [App.selectionTool](../upstream/excalidraw/packages/excalidraw/components/App.selectionTool.ts), [selection tests](../upstream/excalidraw/packages/excalidraw/tests/selection.test.tsx), and [rotation tests](../upstream/excalidraw/packages/excalidraw/tests/rotate.test.tsx).

### E03. Arrows, lines, polygons, and flowcharts: OPEN

Agent `connect` creates bound arrows and labels using upstream helpers. Multi-point line/arrow creation, point dragging, midpoint insertion, deletion, and finalization now use source `LinearElementEditor` handlers and have focused engine evidence; the inspector exposes arrowhead/type controls. The reproduced Shift-drag axis-only approximation was replaced with the actual linear-editor projection: `(100,90)` projects onto the diagonal at `(95,95)`. Source `AppFlowchart` now handles keyboard creation previews and commit/cancel. These engine scenarios do not establish complete native multi-segment creation, elbow-segment editing, fixed-point binding controls, or flowchart feedback.

Acceptance: draw and bind both ends interactively, drag either bound shape, change straight/curved/elbowed types and arrowheads, add/remove/move vertices, close/reopen polygons, edit labels, and duplicate/delete connected groups. Verify the same results through agent commands. Sources: [actionLinearEditor](../upstream/excalidraw/packages/excalidraw/actions/actionLinearEditor.tsx), [actionProperties](../upstream/excalidraw/packages/excalidraw/actions/actionProperties.tsx), [App.flowchart](../upstream/excalidraw/packages/excalidraw/components/App.flowchart.ts).

### E04. Freehand, eraser, shape recognition, and laser: OPEN

The pointer protocol now accepts pressure, and the engine hosts upstream lasso, shape recognition, bucket-fill geometry, and laser geometry/decay. Native laser feedback is transient rather than stored drawing data. Actual stylus pressure delivery, fast eraser crossings, recognition/fill edge cases, temporary eyedropper, and matching visual feedback remain open.

Acceptance: compare pressure-varying stylus strokes, fast eraser crossings, closed fill regions, temporary eyedropper, shape recognition, and transient laser trails. Laser movement must not create document history or dirty a file. Sources: [eraser](../upstream/excalidraw/packages/excalidraw/eraser/index.ts), [laserTrails](../upstream/excalidraw/packages/excalidraw/laserTrails.ts), [App.bucketFill](../upstream/excalidraw/packages/excalidraw/components/App.bucketFill.ts).

### E05. Text and bound text: OPEN

Native in-place text editing now uses engine text sessions, multiple/wrapped lines, nine merged upstream font families, alignment-aware caret/hit geometry, clipboard newlines, visual-row/grapheme navigation, and UTF16 composition/selection. Accessible text value, selection, and editing actions are exposed. Native event tests cover multiline entry and history; actual GPUI font advances match the 19 measured canonical probes. Font subset merging is reproducible and includes fallback coverage and license notices. Wrapping handles, every bound-text action, complex-script caret behavior, platform IME, and assistive-technology actions still need comparison. The ASCII default kerning adapter has browser evidence; it is not a claim about all script shaping.

Acceptance: edit multiline Latin, CJK, RTL, emoji, and combining-character text with IME; select/cut/paste across lines; resize/wrap text; bind/unbind and vertically/horizontally align it; change fonts and container sizes; undo the whole editing session correctly. Compare [App.text](../upstream/excalidraw/packages/excalidraw/components/App.text.ts), [App.textTool](../upstream/excalidraw/packages/excalidraw/components/App.textTool.ts), and [actionBoundText](../upstream/excalidraw/packages/excalidraw/actions/actionBoundText.tsx).

The rotated editor now uses source WYSIWYG position/angle metadata, a separate glyph overlay, inverse pointer geometry, transformed native caret/selection, and candidate-position invalidation. Native tests cover Enter selection replacement, Text-tool caret placement, empty rotated-corner click-through, and one-step text undo. GPU readback at 2x scale verifies glyphs above a later opaque shape. These cases do not establish physical IME behavior or complete complex-script editing.

### E06. Properties, colors, and styles: OPEN

The native inspector now includes arbitrary color/numeric field editing, generated upstream font choices, text alignment/line height, roundness, arrowheads/types, geometry, ordering, grouping, locks, alignment/distribution, frame naming, native crop mode/reset, and mixed-selection display. The native color picker has pointer/keyboard/hex tests; the actual Editor test covers hex editing, canvas eyedropper, and one undoable color draft. Representative source action effects and undo are exercised by the action matrix. These do not establish every control's real-window behavior, all mixed-selection invariants, or crop-handle semantics. Passing arbitrary fields through `set_style` is not equivalent to all upstream property invariants.

Acceptance: apply every property action to the relevant element types and mixed selections, verify defaults for newly drawn elements, copy/paste styles, and compare geometry after font, roundness, arrow type, and shape changes. Source: [actionProperties](../upstream/excalidraw/packages/excalidraw/actions/actionProperties.tsx), [actionStyles](../upstream/excalidraw/packages/excalidraw/actions/actionStyles.ts), [ConvertElementTypePopup](../upstream/excalidraw/packages/excalidraw/components/ConvertElementTypePopup.tsx).

### E07. Ordering, grouping, alignment, distribution, and locks: OPEN

Verified subset: duplication remaps group/binding references in engine tests. Agent commands and native inspector/action controls cover ordering, grouping, alignment, distribution, locking, flips, and unlock-all. Their behavior with nested groups, frames, bound text, and locked elements still needs matching upstream scenarios.

Acceptance: run each operation on grouped, framed, locked, and bound elements, then undo/redo. Ensure a lock prevents the same human and agent mutations as upstream, and explain any deliberate agent override. Sources: [actionZindex](../upstream/excalidraw/packages/excalidraw/actions/actionZindex.tsx), [actionGroup](../upstream/excalidraw/packages/excalidraw/actions/actionGroup.tsx), [actionFlip](../upstream/excalidraw/packages/excalidraw/actions/actionFlip.ts), [actionElementLock](../upstream/excalidraw/packages/excalidraw/actions/actionElementLock.ts).

### E08. Frames, sticky notes, and content membership: OPEN

Verified subset: adapter frame-clipping pixel test. Frame drawing, naming, wrapping, content actions, rendering settings, drag membership, and sticky-note creation now have engine/native paths. Their exact grouping, membership, resizing, and sticky-note text behavior still need upstream comparison.

Acceptance: drag grouped and rotated elements into/out of frames, move/resize frames, rename them, wrap a selection, and toggle frame rendering. Create and resize sticky notes using every upstream handle without changing text unexpectedly. Sources: [actionFrame](../upstream/excalidraw/packages/excalidraw/actions/actionFrame.ts), [App.wrap](../upstream/excalidraw/packages/excalidraw/components/App.wrap.ts), [stickyNotes tests](../upstream/excalidraw/packages/excalidraw/tests/stickyNotes.test.tsx).

### E09. Images, drop, paste, and crop: OPEN

Verified subset: scene image decoding/rendering, editable export round trips, native PNG clipboard insertion/undo, and reusable asset insertion with embedded binary data. Crop/uncrop commands and handles, flips, and image insertion controls exist. Real file-picker/drop behavior, format coverage, crop semantics, image replacement, and large/corrupt images still need acceptance. Ordinary images use insertion; editable PNG/SVG metadata uses scene import.

Acceptance: pick, drop, and paste PNG/JPEG/WebP/SVG images; crop/uncrop/flip/resize them; duplicate and copy them to another document; reopen and export them. Compare data references and pixels with [actionCropEditor](../upstream/excalidraw/packages/excalidraw/actions/actionCropEditor.tsx) and [App.clipboard](../upstream/excalidraw/packages/excalidraw/components/App.clipboard.ts).

### E10. Clipboard interoperability: OPEN

Native clipboard handling now supports text/structured scene payloads and image entries; PNG paste and text editing have GPUI event evidence. Actual browser-to-native copying, platform MIME negotiation, grouped scenes with files/bindings, style paste, SVG clipboard behavior, and positioning still need end-to-end comparison.

Acceptance: copy a grouped diagram with bound labels and an image from the upstream browser into native, then back; repeat across two native documents. Compare IDs/remapping, styles, bindings, files, and undo. Sources: [actionClipboard](../upstream/excalidraw/packages/excalidraw/actions/actionClipboard.tsx), [clipboard tests](../upstream/excalidraw/packages/excalidraw/tests/clipboard.test.tsx).

### E11. Libraries: OPEN

The library now persists independently in a private canonical `.excalidrawlib` file. Actual daemon tests verify shared changes across different drawings, add/remove/import without scene dirtiness or content undo, multi-item insertion in one undo, restart persistence, and legacy migration without resurrecting removed items. Module tests cover source-grid placement, bound text/arrows/groups, image identity collisions, concurrent writers, and import deduplication. Native event tests cover preview search, multi-selection, insertion, dragging to the canvas, removal confirmation, and independent content undo. Real file-picker and Wayland interaction still require acceptance. Hosted browsing/publishing is outside the local-only scope.

Acceptance: import current and legacy libraries, preview and insert several items together, preserve bindings, remove/export/reimport items, and keep the library across reopening documents. Compare [LibraryMenu](../upstream/excalidraw/packages/excalidraw/components/LibraryMenu.tsx), [PublishLibrary](../upstream/excalidraw/packages/excalidraw/components/PublishLibrary.tsx), and [library tests](../upstream/excalidraw/packages/excalidraw/tests/library.test.tsx).

### E12. Files, history, and document settings: OPEN

Verified subset: atomic batch history, extension preservation, and save conflict rejection. History now uses the pinned upstream Store/HistoryDelta machinery, retains deleted tombstones, and updates source version metadata during undo/redo; files and native document extensions join the same transaction. The action matrix compares live user content across undo rather than requiring byte-identical element versions. A [saved-settings regression](../tests/history-acceptance.test.ts) verifies all five source-exported settings through import, navigation, undo/redo, save and reopen, including native grid synchronization while preserving the current viewport/theme. Navigation/selection history boundaries, scene loading, new/clear canvas, project naming, drag/drop import, external-change recovery, and every historical migration still need complete comparison.

Acceptance: load representative old/current files, edit and save back to upstream, preserve unsupported extension data, undo/redo across text/gesture/import/save boundaries, reopen, and compare settings. Test failures while writing and importing without losing the old document. Sources: [actionHistory](../upstream/excalidraw/packages/excalidraw/actions/actionHistory.tsx), [actionCanvas](../upstream/excalidraw/packages/excalidraw/actions/actionCanvas.tsx), [data/restore](../upstream/excalidraw/packages/excalidraw/data/restore.ts).

### E13. Exports and rendered appearance: OPEN

Verified subset: editable metadata and native renderer pixel checks in adapter tests, plus a browser comparison for the reproduced font-kerning case. Export controls now expose background, embedded scene, dark mode, scale, and SVG/PNG copy/save. Selected/frame export and all option combinations still require comparison. Native layer preparation now lives in [src/render.rs](../src/render.rs), with zoom-dependent caching; high-zoom, large-shape, and HiDPI appearance still need visual acceptance.

Acceptance: use matching scenes/settings to compare native canvas, upstream browser canvas, SVG, and PNG at several zoom/DPI levels, including all fonts, rough fills, overlapping opacity, clipped frames, rotated bound text, images, embeds, and arrowheads. Preserve editable metadata when enabled and omit it when disabled. Sources: [actionExport](../upstream/excalidraw/packages/excalidraw/actions/actionExport.tsx), [scene/export](../upstream/excalidraw/packages/excalidraw/scene/export.ts), [native layer rasterization](../src/ipc.rs).

### E14. Navigation, grid, snapping, and modes: OPEN

Pan/zoom/fit, grid, theme/background, object/midpoint snapping, binding settings, snap guides, view-only, zen, and fullscreen now have engine/native paths. This does not establish their modifier semantics, viewport constraints, actual fullscreen/window-manager behavior, or trackpad/touchpad gesture equivalence.

Acceptance: use mouse, trackpad, and keyboard navigation with the inspector/library open, compare fit behavior and pointer-centered zoom, toggle every snapping mode, and test view/zen/fullscreen without allowing forbidden edits. Sources: [snapping](../upstream/excalidraw/packages/excalidraw/snapping.ts), [actionCanvas](../upstream/excalidraw/packages/excalidraw/actions/actionCanvas.tsx), [App.viewport](../upstream/excalidraw/packages/excalidraw/components/App.viewport.ts).

### E15. Search, command palette, statistics, and help: OPEN

The native panels now expose a searchable upstream action registry, text search/results, statistics, element properties, shortcuts, and contextual actions. Search/palette inputs support single-line submission and keyboard navigation. Context menus derive canvas/element/view-mode composition from pinned source lists and predicates, with matrix coverage for text, images, frames, and lines. Native event tests verify a locked-element context menu and typed source-action form, including focus, click occlusion, and undo. Search ordering, complete help content, and operation through actual Wayland input still require acceptance.

Native layout tests cover the overflow tool menu at widths of 480, 640, and 956 pixels, including advanced-tool selection and keyboard/outside-click dismissal. Long editable dialogs retain visible controls at heights of 500 and 1050 pixels, and offscreen links keep their open button inside the viewport. Actual compositor appearance and broader translated layouts remain open.

Acceptance: search text and navigate matches, find an action by name/shortcut, inspect element and scene stats, and invoke relevant context actions for text, arrows, frames, and locked selections. Source: [CommandPalette](../upstream/excalidraw/packages/excalidraw/components/CommandPalette/CommandPalette.tsx), [SearchMenu](../upstream/excalidraw/packages/excalidraw/components/SearchMenu.tsx), [ContextMenu](../upstream/excalidraw/packages/excalidraw/components/ContextMenu.tsx).

### E16. Links, embeds, and generated diagrams: OPEN

Hyperlink controls, authoritative local element/group target selection, follow-link resolution, and Mermaid import now have implementations. Engine tests verify target/group selection, confirm/cancel history, and same-document follow/fit without content history. External URLs are returned as host effects and require a user action to open. CLI tests verify URL validation, exact document selection, element/group selection, and native launch arguments; they do not prove installed URL-handler focus behavior. Mermaid has dedicated conversion tests. Live iframe/video content and diagram/code generation are not established; browser execution needs a separate local host design if retained in scope.

Acceptance: create/edit/open a hyperlink and element link, reopen and resolve it, interact with supported live embeds, and import an editable Mermaid diagram with errors reported clearly. Credentialed/network services need explicit configuration. Sources: [hyperlink](../upstream/excalidraw/packages/excalidraw/components/hyperlink/Hyperlink.tsx), [actionElementLink](../upstream/excalidraw/packages/excalidraw/actions/actionElementLink.ts), [TTDDialog](../upstream/excalidraw/packages/excalidraw/components/TTDDialog/TTDDialog.tsx), [App iframe host](../upstream/excalidraw/packages/excalidraw/components/App.tsx).

### E17. Accessibility, localization, input, and desktop behavior: OPEN

Native localization now uses the actual pinned source language list, translator, and English fallback. At this pin the source exposes 25 eligible languages and 639 translation keys. Action labels/hints use source `setLanguage`/`t`; native buttons, tools, headings, and known controls use explicit source keys or an unambiguous source-English lookup. Native-only labels retain English rather than inventing a second translation catalog. Locale tests verify actual French labels, RTL metadata, persisted cross-daemon preferences, and unchanged scene history. This does not establish full native label coverage, RTL layout, translated dialogs, or locale-specific keyboard behavior. Buttons/text inputs expose accessible roles, labels, editing actions, and keyboard focus traversal. Actual AT-SPI/screen-reader operation, platform IME, high contrast, multi-monitor scaling, touch/pen delivery, and OS clipboard interoperability remain open. Installed local file URLs with spaces and separate document ownership now have actual launch evidence. The available desktop automation driver refused actual Hyprland input because its production input plugin was unavailable; this is an environment limitation, not passing input evidence.

Acceptance: launch from Omarchy's application menu, open a drawing through its file association, operate the editor entirely with keyboard and assistive technology, type through an IME, and test HiDPI/multiple displays on Wayland. Compare translated UI/shortcuts against [i18n](../upstream/excalidraw/packages/excalidraw/i18n.ts). Keep installed software and launch scripts reproducible without editing unrelated system configuration.

### E18. Agent completeness and concurrent editing: OPEN

Verified subset: all advertised engine schemas appear as MCP tools; CLI can call every method; tested CLI/MCP/native operations share one daemon. Dynamic upstream actions, image/Mermaid inputs, assets, frame/linear/crop commands, settings, and text sessions now exist. Their complete semantic equivalence still depends on the editor scenarios above. A registered action or tool is not evidence that its required native host operation works.

Acceptance: repeat each editor scenario through CLI and MCP against a visible native window. Check live selection and rendered PNG, use stable IDs, group edits into one undo step, reject stale revisions, and preserve a human edit interleaved with an agent operation. Never replay an operation with an unknown outcome after disconnect. Verify an agent mutation during an active human drag cannot be silently overwritten by the gesture's captured state.

### E19. Performance and long sessions: OPEN

Native IPC now uses a long-lived incremental subscription with revision checks, cached layers, and separate tracked asset-search/import connections. Server preprocessing keeps asset network/research work outside the document queue. Adjacent geometric pointer moves now coalesce according to source interaction mode, while sample-sensitive tools retain every sample and command/modifier barriers stay ordered. The measured 240-move queue on a 1,000-rectangle scene fell from 2.093 seconds to 124.8 milliseconds. Incremental subscription tests, pointer-order tests, and [benchmark tooling](../scripts/benchmark.ts) establish their measured cases; history cost, memory growth, sustained drawing, and arbitrary large-scene performance remain open.

`bun scripts/benchmark.ts --history 5000` now measures 100 single-element edits and undo with upstream history. In an isolated local run, command median/p95 were 25.33/30.09 ms and undo median/p95 were 30.45/35.25 ms; retained heap showed no net growth after garbage collection (32.74 to 31.67 MiB). The earlier full-snapshot implementation measured 52.27 ms command median, 71.89 ms undo median, and 223.62 MiB retained growth. These measure engine commands, excluding RPC, rendering, and file I/O. Full-scene rollback cloning remains the largest measured command cost.

Acceptance: measure startup, memory, input latency, request bytes, redraw/raster work, export cost, and undo on realistic image-heavy and large diagrams. Drag continuously while another client reads/edits, confirm bounded queues and responsive input, and run a sustained session. Fix measured costs with compact updates or coalesced pointer work before claiming native performance. Avoid a synthetic tiny scene as the only benchmark.

## Hosted and browser-specific behavior

The user explicitly excluded multiplayer and hosted sharing on 2026-10-20. These exclusions narrow the requested parity target; they are not implemented features.

- **H01 Multiplayer, hosted sharing, and collaborator following: OUT OF SCOPE by user request, 2026-10-20.** Room servers, encrypted peer synchronization, remote cursors, and hosted image storage are not required. Source: [Collab](../upstream/excalidraw/excalidraw-app/collab/Collab.tsx).
- **H02 Hosted share/export links and account services: OUT OF SCOPE by user request, 2026-10-20.** Hosted share URLs, public library publishing, and Excalidraw Plus integration are excluded. Local SVG/PNG/file export and local element links remain required. Public asset search is explicitly retained and covered by E20 below.
- **H03 Browser/React host embedding API: OUT OF SCOPE for this local native application.** Literal React props, DOM UI slots, and browser iframe host callbacks are not the native CLI/MCP contract. Live web embeds inside a drawing remain separately unresolved in E16; a local-only application can still need network content if that behavior is retained.

## E20. Cutboard asset discovery and reuse: OPEN

The restored flow searches logos by identity/context, optionally asks the existing authenticated Codex CLI to research public images, validates and normalizes downloaded bytes, keeps source-page/direct-URL/entity/license provenance, and saves a private reusable catalog. CLI/MCP use the authoritative `asset_search`, `asset_cancel`, `asset_import`, `asset_list`, and `asset_place` commands. Native Assets controls show decoded previews and reuse saved assets. Imports embed image bytes and provenance in the document, so reopening a drawing does not depend on the original URL.

Verified subset: five [asset tests](../tests/assets.test.ts), dynamic MCP schema coverage in [agent tests](../tests/agent.test.ts), native saved-preview/use/PNG-clipboard/undo in [GPUI tests](../src/native_tests.rs), an actual public OpenAI logo import, and an actual Codex search followed by successful download/decode of official Hermes Agent PNG/SVG assets. The cross-daemon test verifies that an import updates a different document's catalog fingerprint without transmitting scene data or changing its history. The native pane observes this fingerprint to request a fresh saved list. Research uses a temporary read-only workspace, disables configured MCP servers/shell use, and requires the user's existing Codex login; drawing/editing itself needs no account.

[CLI/MCP acceptance](../tests/asset-acceptance.test.ts) also verifies relative-path image import, catalog reuse after removing the original input, exported PNG pixels, interleaved edits, and insertion-specific undo. The optional public-network case passed with actual logo search, preview decoding, remote import and export; it runs with `CUTBOARD_PUBLIC_ASSET_ACCEPTANCE=1` and stays outside network-independent default verification.

Four [controlled Codex-process tests](../tests/asset-research.test.ts) verify query/context-only arguments and an empty temporary workspace except for the output schema, auth-expired/offline/nonzero diagnostics, malformed/incomplete/missing output rejection, and cancellation cleanup. A child that ignores SIGTERM is force-stopped after one second; the caller retains its cancellation reason and the temporary workspace is removed. These fixtures use no real authentication or network requests. A [native IPC transport test](../src/ipc.rs) holds an import response while pointer/get-state requests complete through the same client, checks correlated success/error results, and verifies close cancels the auxiliary connection without replay.

Acceptance still open: real Wayland search/result selection/cancel/focus; agent import while a visible pane and human edit remain active; actual-provider auth expiry/offline recovery; ambiguous identities beyond the regression cases; image quality/transparency across real examples. Search candidates with failed previews remain explicitly warned and must not be treated as verified usable files. Local application scope does not mean private diagram contents should be sent to public search without the user's chosen query/context.

## Action inventory coverage

Every action in the pinned `ActionName` union is assigned below. This is an audit index, not a claim that the action works. Gestures and tools remain covered by the ledger above even when they have no named action.

- E01/E03: `finalize`, `toggleLinearEditor`, `togglePolygon`, `toggleShapeSwitch`.
- E02/E07: `selectAll`, `deselect`, `duplicateSelection`, `deleteSelectedElements`, `group`, `ungroup`, `sendBackward`, `bringForward`, `sendToBack`, `bringToFront`, `alignTop`, `alignBottom`, `alignLeft`, `alignRight`, `alignVerticallyCentered`, `alignHorizontallyCentered`, `distributeHorizontally`, `distributeVertically`, `flipHorizontal`, `flipVertical`, `unlockAllElements`, `toggleElementLock`.
- E04/E06: `changeStrokeColor`, `changeBackgroundColor`, `changeBucketFillBackgroundColor`, `changeFillStyle`, `changeStrokeWidth`, `changeSloppiness`, `changeFreedrawMode`, `changeStrokeStyle`, `changeArrowhead`, `changeArrowType`, `changeArrowProperties`, `changeOpacity`, `changeRoundness`, `copyStyles`, `pasteStyles`.
- E05: `changeFontSize`, `increaseFontSize`, `decreaseFontSize`, `changeFontFamily`, `changeTextAlign`, `changeVerticalAlign`, `bindText`, `unbindText`, `createContainerFromText`, `wrapTextInContainer`, `autoResize`, `toggleWrap`.
- E08: `selectAllElementsInFrame`, `removeAllElementsFromFrame`, `updateFrameRendering`, `wrapSelectionInFrame`.
- E09: `cropEditor`.
- E10/E13: `copy`, `cut`, `paste`, `copyAsPng`, `copyAsSvg`, `copyText`.
- E11: `addToLibrary`.
- E12: `undo`, `redo`, `changeProjectName`, `saveToActiveFile`, `saveFileToDisk`, `loadScene`, `clearCanvas`.
- E13: `changeExportBackground`, `changeExportEmbedScene`, `changeExportScale`, `exportWithDarkMode`.
- E14: `changeViewBackgroundColor`, `gridMode`, `zenMode`, `objectsSnapMode`, `arrowBinding`, `midpointSnapping`, `zoomIn`, `zoomOut`, `resetZoom`, `zoomToFit`, `zoomToFitSelection`, `zoomToFitSelectionInViewport`, `toggleFullScreen`, `viewMode`, `toggleTheme`.
- E15/E17: `showHints`, `stats`, `toggleShortcuts`, `commandPalette`, `elementStats`, `searchMenu`.
- E16: `hyperlink`, `copyElementLink`, `linkToElement`.
- H01: `goToCollaborator`.

## Upstream and CI acceptance plan: OPEN

1. Keep the upstream submodule pristine and pinned by commit; record the old/new commit in each update PR. Run submodule initialization in clean CI. Do not use `git submodule update --remote` at ordinary app startup or install time.
2. Have the update check compare the upstream action union, tool union, element types, font assets, scene schema/version, directly imported exports, and interaction/history code changed since the prior pin. Every newly discovered action/tool needs a ledger entry; an unchanged adapter API does not imply unchanged behavior.
3. Run locked Bun installation, typecheck, all engine/agent/adapter/native tests, Rust formatting/clippy, and a release build on Linux. Set up uv for the pinned fontTools script lock; run `bun scripts/native-fonts.ts --check` to compare generated font bytes and metrics. Add clean checkout/install checks for launcher/transports and Chromium for the actual browser comparison. Record actual passing commands and failures rather than treating a workflow file as evidence.
4. Maintain matching upstream-browser/native acceptance fixtures for each closed category. Compare scene JSON and exported pixels/SVG, then exercise native pointer, keyboard, dialogs, clipboard, and file pickers on Wayland. Include representative older files and libraries. Keep expected rendering changes reviewable when upstream intentionally changes output.
5. Run measured large-scene/long-session checks and a two-client edit/revision suite. Full upstream unit tests can validate the pristine engine dependency, but cannot validate Cutboard's separate pointer, history, IPC, or GPUI paths.
6. Gate a parity claim on all in-scope P0/E entries being closed with linked evidence. Preserve the user's H exclusions above. A successful launch, green small test suite, or upstream submodule update alone is insufficient.
