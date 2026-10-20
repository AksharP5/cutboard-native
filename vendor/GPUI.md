# GPUI framework patches

`gpui/` contains the published `gpui-pre` 0.3.9 crate, with an input compatibility fix and a headless-rendering test constructor.

- Registry archive: `https://static.crates.io/crates/gpui-pre/gpui-pre-0.3.9.crate`
- Archive SHA-256: `34f61c1cfd36fc9c436af09308c963822ae27a45a84feb21a77ba5c9e051f1c0`
- Patched `src/window.rs` SHA-256: `7db993f4bd1131210438c7161a11c8a51d551d4977dd43779eb701d866b882b2`
- Patched `src/app/test_context.rs` SHA-256: `5f7f5d0a7886352b864f2fd972cfc49ef4c67d93d9c5d1789cef7f3319886383`
- License: [Apache 2.0](gpui/LICENSE-APACHE). The published archive has no NOTICE file.

The original event dispatcher changes input modality for mouse movement and mouse down, but leaves file drops and trackpad pinch gestures in keyboard modality. It translates file drops to mouse events only afterward. Since GPUI suppresses hovered hitboxes in keyboard modality, an external drop or pinch after keyboard input never reaches the app's handler.

The patch classifies `PlatformInput::FileDrop(_)` and `PlatformInput::Pinch(_)` as mouse input in that existing match. It changes no drawing, document or gesture algorithms. `native_file_drop_inserts_pixels_imports_library_and_guards_scene_replacement` reproduces keyboard undo followed by a real GPUI file-drop event. `native_pinch_after_keyboard_keeps_anchor_and_cancel_restores_viewport_without_history` reproduces keyboard input followed by pinch events and verifies zoom, anchor preservation, acknowledgement and cancellation.

The test-only `TestAppContext::build_with_renderer` constructor attaches GPUI's published headless renderer through its existing `TestPlatform::with_platform` factory and accepts the app's assets. Ordinary event tests use native text shaping and scene construction; the explicit ignored GPU test additionally verifies pixels and can save before/after captures. This changes no application runtime API or existing constructor.

When updating GPUI, compare this directory against the new published archive, rerun native acceptance and remove the patch if upstream fixes the event classification. Do not edit Cargo's registry cache.

`gpui-linux/` contains the exact published `gpui-pre-linux` 0.3.9 crate, with one Wayland pinch cancellation fix in `src/linux/wayland/client.rs`.

- Registry archive: `https://static.crates.io/crates/gpui-pre-linux/gpui-pre-linux-0.3.9.crate`
- Archive SHA-256: `e28213c3fde6f13e91ba0b74b90cbaadec9373e36a031eda98561d31059870f3`
- Patched `src/linux/wayland/client.rs` SHA-256: `6334f1e58842cbb57c5b885085f51a37d36b9419e28662b0799fa49b335672ac`
- License: [Apache 2.0](gpui-linux/LICENSE-APACHE). The published archive has no NOTICE file.

The original Wayland handler discards the protocol's `cancelled` flag and always emits `TouchPhase::Ended`. The patch maps nonzero cancellation to `TouchPhase::Cancelled`, allowing Cutboard to restore the starting viewport. Normal completion still emits `Ended`. The native pinch acceptance test verifies application cancellation behavior; physical compositor cancellation remains unverified.

Only the named source files differ in each vendored crate. Remove each patch when the corresponding upstream behavior is available.
