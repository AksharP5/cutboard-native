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
| `shape` | element geometry: bounds, collision, distance, shape generation, text layout, bindings, elbow routing, linear editing, resize, drag, frames, z-order, crop, flowchart, bucket fill | rest of `packages/element` |
| `history` | store, deltas, undo and redo | `packages/history` |
| `render` | static scene, interactive scene, snap lines, SVG and PNG export | `excalidraw/renderer`, `excalidraw/scene`, `element/src/renderElement.ts` |
| `data` | files, library, clipboard formats, charts, inserting Mermaid diagrams, PNG/SVG scene embedding | `excalidraw/data`, `charts`, `clipboard.ts` |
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

## Oracle

`bun --tsconfig-override=oracle/tsconfig.json oracle/<suite>.ts` writes `app/<package>/fixtures/<suite>.json` through `oracle/fixture.ts`. Use its seeded `rng`; cover ordinary cases, edge cases, and a few hundred random ones. Keep each fixture under about 1 MB. Compare floats with a relative tolerance of 1e-9 unless upstream's result is exact, and say why when a looser one is needed.

## Commands

`blood check`, `blood lint`, `blood test app/<package>`, `blood build cutboard.main -o build/cutboard`.
