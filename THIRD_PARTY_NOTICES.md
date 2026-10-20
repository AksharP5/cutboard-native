# Third-party code and assets

- `upstream/excalidraw` is the unmodified Excalidraw repository, pinned as a Git submodule. Its MIT license, attribution, and individual font licenses remain in that directory. Native element construction, geometry, bindings, rendering, file migration, and export call that code directly.
- `src/text_input.rs` was adapted from the GPUI `input.rs` example, Copyright Zed Industries, licensed under Apache-2.0. The Apache license is included as `LICENSE-APACHE`.
- GPUI and its platform libraries are Apache-2.0. The exact dependency versions and upstream revision are recorded in `Cargo.lock` and the `gpui-pre` package metadata.
- Other third-party packages retain the licenses distributed with their source. `Cargo.lock` and `bun.lock` record the installed versions.
