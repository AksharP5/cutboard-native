# Excalidraw parity ledger

Cutboard Native does **not** have full Excalidraw feature parity. It has a native GPUI window, a shared document engine, and working CLI/MCP commands. The unchecked work below remains part of the requested outcome. There is no justified completion percentage.

Baseline: Excalidraw submodule commit `d3a9c2a195182bf65b526ccb7a19de96f4bdfdb3`, audited on 2026-10-20. [The action registry](../upstream/excalidraw/packages/excalidraw/actions/types.ts) declares 101 actions. [ToolType](../upstream/excalidraw/packages/excalidraw/types.ts) declares 19 tools. These inventories are a starting point; gestures, clipboard formats, accessibility, persistence, and hosted behavior also need coverage.

`OPEN` means missing, observably different, or not yet verified. `Verified subset` means only the named tests establish the named behavior. A category closes only when its native interaction, file result, undo behavior, and corresponding agent commands pass the same acceptance scenario against the pinned upstream editor. Passing headless tests cannot close native interaction or visual work.

## Evidence already present

- [Engine tests](../tests/engine.test.ts) cover atomic create and batch rollback, shared revisions, one bound-arrow movement case, one pointer drag undo case, basic text command history, duplicate binding remapping, extension-field preservation, file conflicts, schema discovery, and socket permissions.
- [Adapter tests](../tests/upstream.test.ts) cover native font measurement, vector text output, bound-label layer invalidation, frame clipping, image pixels, JSON/SVG/PNG editable metadata round trips, extension fields, and a legacy library migration. They do not compare native screenshots with browser screenshots.
- [Agent tests](../tests/agent.test.ts) run real CLI processes and an MCP stdio client against one daemon. They cover simultaneous startup, shared edits, batch rollback and undo, saved files, caller-relative export paths, manifest/schema agreement, PNG image responses, malformed parameters, and wrong-document rejection.
- [Native text unit tests](../src/text_input.rs) cover UTF16/surrogate range conversion, combining characters, ZWJ grapheme navigation, newline normalization, relative composition selection during repeated replacement, and soft-wrap caret affinity. They do not establish native rendering, clipboard, platform IME, or assistive-technology correctness.
- The document and renderer use pinned upstream constructors, binding helpers, restoration, serialization, fonts, and rendering. [Pointer gestures and history](../engine/document.ts) are local implementations. Importing upstream helper functions does not establish upstream interaction parity.

## Release blockers

These are acceptance requirements, not a list of cosmetic differences. Native UI references below point to [src/main.rs](../src/main.rs), input behavior to [src/text_input.rs](../src/text_input.rs), and transport behavior to [src/ipc.rs](../src/ipc.rs).

### P0-1. Correct document ownership and recovery: OPEN

The CLI checks explicit file identity. The native startup path must make the same check before attaching to an existing socket. Direct native `--file` startup must use the same file-to-socket mapping as the CLI. A successful response from an unrelated running document is insufficient.

Acceptance: open two different files through the installed launcher and CLI, keep both windows open, edit each through MCP, and confirm that only the intended file/window changes. Reconnect after engine exit without replaying a mutation. Restart after a crash and recover the last saved document. Verify stale socket and startup-lock handling without modifying another document or a shared directory.

### P0-2. Native controls must call implemented commands: OPEN

Every method sent by native controls must appear in [commandSchemas](../engine/protocol.ts), including clipboard and image commands. Library import must call `library_import`, not scene `import_file`. A button or keyboard shortcut is not implemented if it only reaches an unknown-command error.

Acceptance: activate every visible button and documented shortcut in a real window, including image insertion and system clipboard operations. Record the resulting scene and confirm that no method is missing. Repeat each document-changing action through CLI and MCP. Maintain this contract check when adding controls.

### P0-3. Honest save state and no discarded edits: OPEN

The native state handler currently assigns a saved-status string on every snapshot. Explicit-file documents can still be dirty. Opening a different file clears the current document and history; there is no native save/discard/cancel flow. The app needs a deliberate save/recovery policy for explicit files and window closure.

Acceptance: modify an explicit file without saving, then open another file or close the window. Save, discard, and cancel must behave as stated. A write permission failure or external-file conflict must leave the original file and unsaved scene recoverable. The status must reflect `snapshot.dirty` and actual successful persistence. Verify editable PNG/SVG import followed by Save cannot accidentally replace the source image with JSON.

## Editor work

### E01. Drawing tools and tool state: OPEN

The toolbar exposes a subset of the upstream tools. The protocol lacks lasso, autoshape, bucket fill, and magic frame as active tools. Sticky notes and embeds have no complete native tool flow. The current pointer implementation retains the active drawing tool rather than reproducing upstream tool-finalization and tool-lock behavior.

Acceptance: draw each of the 19 [upstream tools](../upstream/excalidraw/packages/excalidraw/types.ts), including negative-direction drags, click creation, Shift constraints, cancellation, and repeated drawing with tool lock on/off. Compare the scene and visible feedback. See [App.drawshape](../upstream/excalidraw/packages/excalidraw/components/App.drawshape.ts), [App.toolDrag](../upstream/excalidraw/packages/excalidraw/components/App.toolDrag.ts), and [App.bucketFill](../upstream/excalidraw/packages/excalidraw/components/App.bucketFill.ts).

### E02. Selection, groups, handles, and transforms: OPEN

The engine implements hit testing, a rectangular marquee, translation, and upstream transform-handle/transform helpers for a selected element. This is a partial integration, not verification of upstream gesture semantics. Lasso, rotated selection feedback, group entry/exit, overlapping-element cycling, multi-selection transforms, edge-handle behavior, aspect-ratio constraints, center resizing, and flip behavior are not established end to end.

Acceptance: transform nested groups, rotated shapes, images, bound labels, and multi-selections using every upstream handle and modifier. Verify bindings and frame membership after crossing/flipping bounds. Compare the visible selection and exact resulting geometry with [App.selectionTool](../upstream/excalidraw/packages/excalidraw/components/App.selectionTool.ts), [selection tests](../upstream/excalidraw/packages/excalidraw/tests/selection.test.tsx), and [rotation tests](../upstream/excalidraw/packages/excalidraw/tests/rotate.test.tsx).

### E03. Arrows, lines, polygons, and flowcharts: OPEN

Agent `connect` creates bound arrows and labels using upstream helpers. Pointer-drawn arrows/lines currently start with two points. Basic vertex movement and binding use upstream `LinearElementEditor`; a complete native linear-editing flow, adding/removing intermediate points, midpoint controls, polygon finalization, elbow-segment editing, fixed-point binding controls, flowchart creation UI, and arrowhead/type inspector remain unverified or missing.

Acceptance: draw and bind both ends interactively, drag either bound shape, change straight/curved/elbowed types and arrowheads, add/remove/move vertices, close/reopen polygons, edit labels, and duplicate/delete connected groups. Verify the same results through agent commands. Sources: [actionLinearEditor](../upstream/excalidraw/packages/excalidraw/actions/actionLinearEditor.tsx), [actionProperties](../upstream/excalidraw/packages/excalidraw/actions/actionProperties.tsx), [App.flowchart](../upstream/excalidraw/packages/excalidraw/components/App.flowchart.ts).

### E04. Freehand, eraser, shape recognition, and laser: OPEN

Freehand captures points with fixed pressure. The native pointer protocol does not carry pen pressure/type. Erasing uses point hit tests during motion. The engine returns without drawing a laser trail. Lasso, autoshape recognition, bucket fill, temporary eyedropper, pressure mode, and transient eraser/laser feedback remain open.

Acceptance: compare pressure-varying stylus strokes, fast eraser crossings, closed fill regions, temporary eyedropper, shape recognition, and transient laser trails. Laser movement must not create document history or dirty a file. Sources: [eraser](../upstream/excalidraw/packages/excalidraw/eraser/index.ts), [laserTrails](../upstream/excalidraw/packages/excalidraw/laserTrails.ts), [App.bucketFill](../upstream/excalidraw/packages/excalidraw/components/App.bucketFill.ts).

### E05. Text and bound text: OPEN

Agent commands can create multiline text and attach text to a container. The native input component now measures and renders multiple/wrapped lines, preserves clipboard newlines, navigates visual rows and graphemes, and tracks UTF16 composition ranges and system-initiated selection. It exposes an accessible multiline-text role, text value/selection, and focus/value/replacement/selection actions. Full in-place canvas integration, font/line-height matching, wrapping handles, text binding/unbinding, auto-resize, and text-to-container controls still require upstream comparison. Platform IME, RTL selection, assistive-technology actions, and native keyboard/clipboard behavior have no complete acceptance evidence.

Acceptance: edit multiline Latin, CJK, RTL, emoji, and combining-character text with IME; select/cut/paste across lines; resize/wrap text; bind/unbind and vertically/horizontally align it; change fonts and container sizes; undo the whole editing session correctly. Compare [App.text](../upstream/excalidraw/packages/excalidraw/components/App.text.ts), [App.textTool](../upstream/excalidraw/packages/excalidraw/components/App.textTool.ts), and [actionBoundText](../upstream/excalidraw/packages/excalidraw/actions/actionBoundText.tsx).

### E06. Properties, colors, and styles: OPEN

The native inspector now includes arbitrary color/numeric field editing, upstream font IDs, text alignment/line height, roundness, arrowheads/types, geometry, ordering, grouping, locks, alignment/distribution, frame naming, image crop values/reset, and mixed-selection display. The controls still need real-window validation against upstream semantics; the action host must support every invoked action. A visual color picker/eyedropper, shape conversion, freehand modes, interactive crop handles, and complete mixed-selection behavior remain open. Passing arbitrary fields through `set_style` is not equivalent to all upstream property invariants.

Acceptance: apply every property action to the relevant element types and mixed selections, verify defaults for newly drawn elements, copy/paste styles, and compare geometry after font, roundness, arrow type, and shape changes. Source: [actionProperties](../upstream/excalidraw/packages/excalidraw/actions/actionProperties.tsx), [actionStyles](../upstream/excalidraw/packages/excalidraw/actions/actionStyles.ts), [ConvertElementTypePopup](../upstream/excalidraw/packages/excalidraw/components/ConvertElementTypePopup.tsx).

### E07. Ordering, grouping, alignment, distribution, and locks: OPEN

Verified subset: duplication remaps group/binding references in engine tests. Agent commands exist for ordering, grouping, alignment, distribution, and locking; native controls cover fewer operations. Local ordering/ungroup behavior has not been compared against upstream nested groups, frames, bound text, or locked elements. Flip and unlock-all have no complete native flow.

Acceptance: run each operation on grouped, framed, locked, and bound elements, then undo/redo. Ensure a lock prevents the same human and agent mutations as upstream, and explain any deliberate agent override. Sources: [actionZindex](../upstream/excalidraw/packages/excalidraw/actions/actionZindex.tsx), [actionGroup](../upstream/excalidraw/packages/excalidraw/actions/actionGroup.tsx), [actionFlip](../upstream/excalidraw/packages/excalidraw/actions/actionFlip.ts), [actionElementLock](../upstream/excalidraw/packages/excalidraw/actions/actionElementLock.ts).

### E08. Frames, sticky notes, and content membership: OPEN

Verified subset: adapter frame-clipping pixel test. Ordinary frame drawing exists, but membership updates on drag, wrap selection, frame renaming, frame visibility/clipping controls, select/remove all frame contents, and sticky-note-specific sizing/text behavior lack complete native implementations and tests.

Acceptance: drag grouped and rotated elements into/out of frames, move/resize frames, rename them, wrap a selection, and toggle frame rendering. Create and resize sticky notes using every upstream handle without changing text unexpectedly. Sources: [actionFrame](../upstream/excalidraw/packages/excalidraw/actions/actionFrame.ts), [App.wrap](../upstream/excalidraw/packages/excalidraw/components/App.wrap.ts), [stickyNotes tests](../upstream/excalidraw/packages/excalidraw/tests/stickyNotes.test.tsx).

### E09. Images, drop, paste, and crop: OPEN

Verified subset: existing scene image decoding, pixel rendering, and editable image export round trips. Native image insertion must be exercised through its file picker. Crop editing, uncrop handles, image flip, drop positioning, image clipboard MIME types, image replacement, and large/corrupt image behavior are unverified or missing. The scene importer only accepts editable scene metadata in PNG/SVG; ordinary images require a separate insertion path.

Acceptance: pick, drop, and paste PNG/JPEG/WebP/SVG images; crop/uncrop/flip/resize them; duplicate and copy them to another document; reopen and export them. Compare data references and pixels with [actionCropEditor](../upstream/excalidraw/packages/excalidraw/actions/actionCropEditor.tsx) and [App.clipboard](../upstream/excalidraw/packages/excalidraw/components/App.clipboard.ts).

### E10. Clipboard interoperability: OPEN

Internal document copying is insufficient. Native clipboard handling currently reads/writes text only. Cross-copy with upstream Excalidraw, structured scene payloads including files, plain text, selected text, cut, pasted styles, image/SVG clipboard formats, and paste positioning must all be verified.

Acceptance: copy a grouped diagram with bound labels and an image from the upstream browser into native, then back; repeat across two native documents. Compare IDs/remapping, styles, bindings, files, and undo. Sources: [actionClipboard](../upstream/excalidraw/packages/excalidraw/actions/actionClipboard.tsx), [clipboard tests](../upstream/excalidraw/packages/excalidraw/tests/clipboard.test.tsx).

### E11. Libraries: OPEN

Verified subset: adapter migration of a version-1 library. Engine import uses the validated adapter; its library operations store a local document extension and do not yet prove upstream library persistence semantics. The native panel only exposes add/import, with no complete rendered item list, search, drag insertion, selection/removal, export, browse, or publish acceptance evidence.

Acceptance: import current and legacy libraries, preview and insert several items together, preserve bindings, remove/export/reimport items, and keep the library across reopening documents. Compare [LibraryMenu](../upstream/excalidraw/packages/excalidraw/components/LibraryMenu.tsx), [PublishLibrary](../upstream/excalidraw/packages/excalidraw/components/PublishLibrary.tsx), and [library tests](../upstream/excalidraw/packages/excalidraw/tests/library.test.tsx).

### E12. Files, history, and document settings: OPEN

Verified subset: atomic batch history, extension preservation, and save conflict rejection. Scene loading, new/clear canvas, project naming, drag/drop import, external-change recovery, and every historical migration still need native scenarios. History stores local full snapshots with a 100-entry cap rather than using upstream history. Loaded viewport and display settings are not all mapped into native UI state.

Acceptance: load representative old/current files, edit and save back to upstream, preserve unsupported extension data, undo/redo across text/gesture/import/save boundaries, reopen, and compare settings. Test failures while writing and importing without losing the old document. Sources: [actionHistory](../upstream/excalidraw/packages/excalidraw/actions/actionHistory.tsx), [actionCanvas](../upstream/excalidraw/packages/excalidraw/actions/actionCanvas.tsx), [data/restore](../upstream/excalidraw/packages/excalidraw/data/restore.ts).

### E13. Exports and rendered appearance: OPEN

Verified subset: editable metadata and native renderer pixel checks in adapter tests. Exports always embed a scene and expose no complete export-options UI. Background/transparent background, scale, padding, dark export, selected-only export, frame export, copied SVG/PNG, and vector/font behavior require comparison. Native layers are rasterized by resvg at up to 2x and capped at 4096 pixels per side, which requires high-zoom and large-shape visual verification.

Acceptance: use matching scenes/settings to compare native canvas, upstream browser canvas, SVG, and PNG at several zoom/DPI levels, including all fonts, rough fills, overlapping opacity, clipped frames, rotated bound text, images, embeds, and arrowheads. Preserve editable metadata when enabled and omit it when disabled. Sources: [actionExport](../upstream/excalidraw/packages/excalidraw/actions/actionExport.tsx), [scene/export](../upstream/excalidraw/packages/excalidraw/scene/export.ts), [native layer rasterization](../src/ipc.rs).

### E14. Navigation, grid, snapping, and modes: OPEN

Pan, zoom, fit, theme controls, and a grid exist. Grid snapping is local pointer rounding; upstream object snapping, midpoint snapping, binding toggle, snap guides, canvas background control, view-only mode, zen mode, fullscreen, and viewport constraints are not complete. Theme must affect rendered elements and exports as well as chrome. Trackpad/touchpad gesture behavior remains unverified.

Acceptance: use mouse, trackpad, and keyboard navigation with the inspector/library open, compare fit behavior and pointer-centered zoom, toggle every snapping mode, and test view/zen/fullscreen without allowing forbidden edits. Sources: [snapping](../upstream/excalidraw/packages/excalidraw/snapping.ts), [actionCanvas](../upstream/excalidraw/packages/excalidraw/actions/actionCanvas.tsx), [App.viewport](../upstream/excalidraw/packages/excalidraw/components/App.viewport.ts).

### E15. Search, command palette, statistics, and help: OPEN

The current Ctrl+K modal accepts a raw command name plus JSON. It does not provide the upstream searchable command palette, contextual command availability, text search/navigation, statistics, element dimensions/properties, or full shortcut/help content. Context-click opens the general menu rather than upstream's contextual actions.

Acceptance: search text and navigate matches, find an action by name/shortcut, inspect element and scene stats, and invoke relevant context actions for text, arrows, frames, and locked selections. Source: [CommandPalette](../upstream/excalidraw/packages/excalidraw/components/CommandPalette/CommandPalette.tsx), [SearchMenu](../upstream/excalidraw/packages/excalidraw/components/SearchMenu.tsx), [ContextMenu](../upstream/excalidraw/packages/excalidraw/components/ContextMenu.tsx).

### E16. Links, embeds, and generated diagrams: OPEN

Persisted link/embed fields and placeholder rendering do not implement hyperlink navigation, link editing, element deep links, live iframe/video content, or browser interactions. There is no native Mermaid/text-to-diagram editor, diagram-to-code flow, or magic-frame generation. A GPUI canvas alone cannot execute a website; live embeds need an explicit browser-host design and policy.

Acceptance: create/edit/open a hyperlink and element link, reopen and resolve it, interact with supported live embeds, and import an editable Mermaid diagram with errors reported clearly. Credentialed/network services need explicit configuration. Sources: [hyperlink](../upstream/excalidraw/packages/excalidraw/components/hyperlink/Hyperlink.tsx), [actionElementLink](../upstream/excalidraw/packages/excalidraw/actions/actionElementLink.ts), [TTDDialog](../upstream/excalidraw/packages/excalidraw/components/TTDDialog/TTDDialog.tsx), [App iframe host](../upstream/excalidraw/packages/excalidraw/components/App.tsx).

### E17. Accessibility, localization, input, and desktop behavior: OPEN

Native labels and help text are hardcoded English. Screen-reader semantics, keyboard traversal, focus restoration, high contrast, scaling, tooltips, IME positioning, touch/pen input, multi-monitor coordinates, OS clipboard behavior, and desktop file associations have no complete acceptance evidence. Super+Space discovery must be verified after explicit user-authorized installation.

Acceptance: launch from Omarchy's application menu, open a drawing through its file association, operate the editor entirely with keyboard and assistive technology, type through an IME, and test HiDPI/multiple displays on Wayland. Compare translated UI/shortcuts against [i18n](../upstream/excalidraw/packages/excalidraw/i18n.ts). Keep installed software and launch scripts reproducible without editing unrelated system configuration.

### E18. Agent completeness and concurrent editing: OPEN

Verified subset: all currently advertised engine schemas appear as MCP tools; CLI can call every method, and tested CLI/MCP operations share one daemon. This does not mean the agent can perform every upstream action. Missing native behavior generally lacks a semantic agent command too. Image/Mermaid inputs, full property editing, frame/linear/crop tools, clipboard formats, settings, and future commands need coverage as their implementations land.

Acceptance: repeat each editor scenario through CLI and MCP against a visible native window. Check live selection and rendered PNG, use stable IDs, group edits into one undo step, reject stale revisions, and preserve a human edit interleaved with an agent operation. Never replay an operation with an unknown outcome after disconnect. Verify an agent mutation during an active human drag cannot be silently overwritten by the gesture's captured state.

### E19. Performance and long sessions: OPEN

The native client polls for state, opens a new connection per request, and requests a full snapshot after each command. Each snapshot contains the complete document and rendered layers. Pointer moves use the same queue, and undo uses full document copies. Cached layer rasterization helps unchanged shapes but does not eliminate full-state serialization or large-scene allocations. Layer cache pruning also scans the snapshot repeatedly.

Acceptance: measure startup, memory, input latency, request bytes, redraw/raster work, export cost, and undo on realistic image-heavy and large diagrams. Drag continuously while another client reads/edits, confirm bounded queues and responsive input, and run a sustained session. Fix measured costs with compact updates or coalesced pointer work before claiming native performance. Avoid a synthetic tiny scene as the only benchmark.

## Hosted and browser-specific behavior

These remain requested features unless the user explicitly changes scope. They are not silently excluded because the editor is native.

- **H01 Multiplayer, sharing, and following: OPEN.** Local CLI/MCP sharing is not Excalidraw multiplayer. [Collab](../upstream/excalidraw/excalidraw-app/collab/Collab.tsx), [Portal](../upstream/excalidraw/excalidraw-app/collab/Portal.tsx), and [Firebase storage](../upstream/excalidraw/excalidraw-app/data/firebase.ts) implement room communication, encryption, image storage, remote cursors, and collaborator following. Acceptance requires two real peers, offline/reconnect and conflict scenarios, image delivery, room/share-link lifecycle, and compatible encryption. Hosting/credentials and which service is operated must be decided explicitly.
- **H02 Share/export links and external services: OPEN.** Web share links, QR/export flows, public library browsing/publishing, Excalidraw Plus export, and AI/network services have external contracts. See [web app data](../upstream/excalidraw/excalidraw-app/data/index.ts), [ShareDialog](../upstream/excalidraw/excalidraw-app/share/ShareDialog.tsx), and [AI](../upstream/excalidraw/excalidraw-app/components/AI.tsx). Acceptance must use authorized test services and confirm native deep-link handling. The existence of upstream source does not supply credentials or permission to use hosted services.
- **H03 Browser embedding API: OPEN.** React props, host callbacks, custom tools, UI slots, and iframe DOM behavior cannot be reproduced by exposing JSON document commands alone. See [ExcalidrawProps](../upstream/excalidraw/packages/excalidraw/types.ts). Define a corresponding native host/plugin contract and verify intended host integrations; keep literal browser/React compatibility distinct from equivalent editor behavior.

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
3. Run locked Bun installation, typecheck, all engine/agent/adapter tests, Rust formatting/check/tests, and a release build on Linux. Add a clean checkout/install test for the launcher and both transports. Record actual passing commands and failures rather than treating a workflow file as evidence.
4. Maintain matching upstream-browser/native acceptance fixtures for each closed category. Compare scene JSON and exported pixels/SVG, then exercise native pointer, keyboard, dialogs, clipboard, and file pickers on Wayland. Include representative older files and libraries. Keep expected rendering changes reviewable when upstream intentionally changes output.
5. Run measured large-scene/long-session checks and a two-client edit/revision suite. Full upstream unit tests can validate the pristine engine dependency, but cannot validate Cutboard's separate pointer, history, IPC, or GPUI paths.
6. Gate a parity claim on all P0, E, and H entries being closed with linked evidence, or on an explicit user-approved scope change recorded here. A successful launch, green small test suite, or upstream submodule update alone is insufficient.
