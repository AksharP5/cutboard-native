# GPUI framework patches

`gpui/` contains the published `gpui-pre` 0.3.9 crate, with an input compatibility fix, a headless-rendering test constructor and raw pen/touch contact delivery.

Changed files: `src/app.rs`, `src/app/test_context.rs`, `src/elements/div.rs`, `src/gestures.rs`, `src/interactive.rs` and `src/window.rs`. New file: `tests/raw_touch.rs`. Each changed file starts with a one-line notice.

- Registry archive: `https://static.crates.io/crates/gpui-pre/gpui-pre-0.3.9.crate`
- Archive SHA-256: `34f61c1cfd36fc9c436af09308c963822ae27a45a84feb21a77ba5c9e051f1c0`
- License: [Apache 2.0](gpui/LICENSE-APACHE). The published archive has no NOTICE file.

The original event dispatcher changes input modality for mouse movement and mouse down, but leaves file drops and trackpad pinch gestures in keyboard modality. It translates file drops to mouse events only afterward. Since GPUI suppresses hovered hitboxes in keyboard modality, an external drop or pinch after keyboard input never reaches the app's handler.

The patch classifies `PlatformInput::FileDrop(_)` and `PlatformInput::Pinch(_)` as mouse input in that existing match. It changes no drawing, document or gesture algorithms. `native_file_drop_inserts_pixels_imports_library_and_guards_scene_replacement` reproduces keyboard undo followed by a real GPUI file-drop event. `native_pinch_after_keyboard_keeps_anchor_and_cancel_restores_viewport_without_history` reproduces keyboard input followed by pinch events and verifies zoom, anchor preservation, acknowledgement and cancellation.

The test-only `TestAppContext::build_with_renderer` constructor attaches GPUI's published headless renderer through its existing `TestPlatform::with_platform` factory and accepts the app's assets. Ordinary event tests use native text shaping and scene construction; the explicit ignored GPU test additionally verifies pixels and can save before/after captures. This changes no application runtime API or existing constructor.

Raw contacts: `Window::on_raw_touch` offers each starting pen or touch contact to the topmost visible listener, which then receives that contact's remaining events even outside its bounds. Contacts carry their source (`TouchSource::Touch` or `Pen`), pressure, platform timestamp and modifiers. Windows and the app cancel live contacts before closing. `tests/raw_touch.rs` covers this dispatch.

When updating GPUI, compare this directory against the new published archive, rerun native acceptance and remove the patch if upstream fixes the event classification. Do not edit Cargo's registry cache.

`gpui-linux/` contains the published `gpui-pre-linux` 0.3.9 crate, with a Wayland pinch cancellation fix and Wayland tablet pen and touchscreen input.

Changed files: `src/linux/wayland/client.rs`, `serial.rs` and `window.rs`. New files: `src/linux/wayland/tablet.rs` and `touch.rs`. Each changed file starts with a one-line notice.

- Registry archive: `https://static.crates.io/crates/gpui-pre-linux/gpui-pre-linux-0.3.9.crate`
- Archive SHA-256: `e28213c3fde6f13e91ba0b74b90cbaadec9373e36a031eda98561d31059870f3`
- License: [Apache 2.0](gpui-linux/LICENSE-APACHE). The published archive has no NOTICE file.

The original Wayland handler discards the protocol's `cancelled` flag and always emits `TouchPhase::Ended`. The patch maps nonzero cancellation to `TouchPhase::Cancelled`, allowing Cutboard to restore the starting viewport. Normal completion still emits `Ended`. The native pinch acceptance test verifies application cancellation behavior; physical compositor cancellation remains unverified.

`tablet.rs` binds the tablet-v2 protocol and delivers pen contacts with pressure and hardware timestamps. `touch.rs` keeps touchscreen contacts in arrival order with fresh IDs shared with pen contacts. `serial.rs` lets touch presses supply selection serials, and `window.rs` routes these contacts to the focused surface.

Only the files named above differ from the published archives; diff against the archive to see every change. Remove each patch when the corresponding upstream behavior is available.
