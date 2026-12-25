# Third-party code and assets

- `upstream/excalidraw` is the unmodified Excalidraw repository, pinned as a Git submodule. Its MIT license, attribution, and individual font licenses remain in that directory. Native element construction, geometry, bindings, rendering, file migration, and export call that code directly.
- `src/text_input.rs` was adapted from the GPUI `input.rs` example, Copyright Zed Industries, licensed under Apache-2.0. The Apache license is included as `LICENSE-APACHE`.
- GPUI and its platform libraries are Apache-2.0. The exact dependency versions and upstream revision are recorded in `Cargo.lock` and the `gpui-pre` package metadata.
- `vendor/gpui` and `vendor/gpui-linux` are copies of the Apache-2.0 `gpui-pre` and `gpui-pre-linux` 0.3.9 crates from [Zed](https://github.com/zed-industries/zed), each with its `LICENSE-APACHE`. Cutboard Native changed them; [vendor/GPUI.md](vendor/GPUI.md) lists every changed and new file and what changed, and each changed file starts with a notice.
- Native tool icons are generated from Excalidraw's MIT-licensed source. Merged font assets retain their source hashes and licenses in `assets/fonts/catalog.json` and `assets/fonts/LICENSES.txt`.
- The LobeHub logo catalog is derived from `@lobehub/icons-static-svg`, MIT, Copyright 2023 LobeHub. Its pinned version, source, and license are recorded in `assets/catalog/lobe-logos.json`. Downloaded assets retain their individual provenance and license information.
- `app/mermaid` is a port of Pele (MIT, Copyright 2026 kepano) and `@excalidraw/mermaid-to-excalidraw` (MIT, Copyright 2023 Excalidraw), tested on definitions from Pele's and Mermaid's tests and documentation. `app/mermaid/LICENSES.txt` holds the notices.
- `app/typeface` contains ports of parts of HarfBuzz (Old MIT), Chromium and Skia (BSD) and FreeType (FreeType License), tables generated from the Unicode Character Database (Unicode License V3), and test fixtures cut from Noto fonts (OFL 1.1). `app/typeface/LICENSES.txt` says what came from where and holds the notices.
- Other third-party packages retain the licenses distributed with their source. `Cargo.lock` and `bun.lock` record the installed versions.
