# Upstream action compatibility

This audit targets upstream commit `d3a9c2a195182bf65b526ccb7a19de96f4bdfdb3`. Its `ActionName` union declares 101 actions. `actions/index` registers 95 of them; history, several host actions, and an obsolete container action are not registered there. Cutboard also exposes the upstream conversion helper as `changeElementType`, which is outside that union.

Calling an upstream `perform` function establishes only the engine behavior. A returned dialog flag, successful clipboard payload, or registered action does not establish a working native panel, OS clipboard, gesture, or external service. The broader acceptance ledger is [parity.md](parity.md).

## Contractual evidence

[action-compatibility.test.ts](../tests/action-compatibility.test.ts) exercises these contracts through `DocumentStore`:

- Group then ungroup removes the selected group. Unwrapping and rewrapping a labelled diamond restores its original element IDs and shape type. This requires stable selected-element map identity across actions because upstream `AppWrap` retains session state.
- Navigation and selection leave a saved drawing clean and do not consume a content undo. Undo preserves the current viewport.
- Invalid action output rolls back elements, UI selection, revision, and redo history, including changes to the default style when nothing is selected. Zero zoom must be rejected.
- Clipboard actions return explicit native clipboard data. Image files survive property actions and undo, and copied PNG data is decodable.
- Export settings alter actual PNG dimensions, alpha, metadata, and export theme. SVG dimensions and editable metadata follow the same settings. Export preferences and runtime viewport dimensions do not leak into canonical scene metadata; unknown extension properties survive.
- Search uses literal `originalText`, frame names, source search ordering, and live elements. Statistics use upstream transformed bounds rather than raw width/height.

[upstream.test.ts](../tests/upstream.test.ts) additionally covers actual upstream font measurements, vector text conversion, bound-label cache invalidation, frame clipping, editable JSON/SVG/PNG image round trips, rejection of unknown element types/duplicate IDs, extension preservation, and legacy library migration.

The tests are targeted integration contracts. They do not execute all 101 actions or establish complete UI parity.

## Action inventory

Every source action appears once below. “Engine” means its source implementation can run through the action bridge; it still needs representative type/selection and native acceptance. Native adapters deliberately replace browser host effects while retaining the shared document service.

| Surface | Actions | Required acceptance beyond dispatch |
| --- | --- | --- |
| Selection, duplication, deletion | `selectAll`, `deselect`, `duplicateSelection`, `deleteSelectedElements` | Bound text, nested groups, frames, locks, editing vertices, duplication list markers, and undo. |
| Ordering, grouping, alignment, distribution, flip, lock | `sendBackward`, `bringForward`, `sendToBack`, `bringToFront`, `group`, `ungroup`, `alignTop`, `alignBottom`, `alignLeft`, `alignRight`, `alignVerticallyCentered`, `alignHorizontallyCentered`, `distributeHorizontally`, `distributeVertically`, `flipHorizontal`, `flipVertical`, `unlockAllElements`, `toggleElementLock` | Source scene map and selection-group state must remain consistent. Group/ungroup has a focused regression; nested/framed/locked combinations remain open. |
| Shape properties | `changeStrokeColor`, `changeBackgroundColor`, `changeBucketFillBackgroundColor`, `changeFillStyle`, `changeStrokeWidth`, `changeSloppiness`, `changeFreedrawMode`, `changeStrokeStyle`, `changeArrowhead`, `changeArrowType`, `changeArrowProperties`, `changeOpacity`, `changeRoundness`, `copyStyles`, `pasteStyles` | Validate output and defaults even without a selection. Arrow binding/geometry, shape conversion, mixed selections, and style clipboard require source comparisons. |
| Text properties and containers | `changeFontSize`, `increaseFontSize`, `decreaseFontSize`, `changeFontFamily`, `changeTextAlign`, `changeVerticalAlign`, `bindText`, `unbindText`, `createContainerFromText`, `wrapTextInContainer`, `autoResize`, `toggleWrap` | `createContainerFromText` is declared but not registered. Use an explicit compatible alias or mark it unavailable. Wrapping identity has a focused regression; complete text editing and IME remain separate. |
| Linear and shape interaction | `finalize`, `toggleLinearEditor`, `togglePolygon`, `toggleShapeSwitch` | `finalize` needs the actual active gesture/editor state. Shape switching uses a Jotai popup upstream; Cutboard must open its native picker and call the actual conversion helper. A successful flag alone is insufficient. |
| Frames | `selectAllElementsInFrame`, `removeAllElementsFromFrame`, `updateFrameRendering`, `wrapSelectionInFrame` | Frame membership, selected child groups, wrap/unwrap, clipping, name rendering, and undo. |
| Image cropping | `cropEditor` | Source action only sets crop state. Native uncropped preview, crop handles, drag modifiers, natural dimensions, clipping, and exit semantics must work. |
| Clipboard | `copy`, `cut`, `paste`, `copyAsPng`, `copyAsSvg`, `copyText` | Browser effects require native adapters. Verify OS MIME handling and cross-copy with upstream, including image files and bound labels. Focused tests prove returned text/image payloads and file retention. |
| Library | `addToLibrary` | Native library persistence, rendered previews, selection, insertion, import/export, and publish/browse behavior. |
| Content history and files | `undo`, `redo`, `changeProjectName`, `saveToActiveFile`, `saveFileToDisk`, `loadScene`, `clearCanvas` | `undo`/`redo` are constructed separately upstream. Manifest and `run_action` need explicit aliases to the authoritative history. Native pickers must not report success before the file operation completes. Saving an imported editable PNG/SVG must not overwrite it with JSON. |
| Export options | `changeExportBackground`, `changeExportEmbedScene`, `changeExportScale`, `exportWithDarkMode` | Settings are passed through upstream `getExportConfigFromAppState` for actual native Canvas2D/SVG artifacts. Native export dialog and matching-browser pixel acceptance remain open. |
| Navigation and display modes | `changeViewBackgroundColor`, `gridMode`, `zenMode`, `objectsSnapMode`, `arrowBinding`, `midpointSnapping`, `zoomIn`, `zoomOut`, `resetZoom`, `zoomToFit`, `zoomToFitSelection`, `zoomToFitSelectionInViewport`, `toggleFullScreen`, `viewMode`, `toggleTheme` | State flags must drive native interaction/rendering. Object snapping, hints, fit viewport accounting, view-only input blocking, and full-screen window effects cannot be inferred from action results. API actions intentionally bypass UI availability checks upstream. |
| Search, statistics, help, and palette | `showHints`, `stats`, `toggleShortcuts`, `commandPalette`, `elementStats`, `searchMenu` | `commandPalette` and `elementStats` are declared but unregistered. Native panels need actual content, focus/close behavior, search navigation, dimensions, and context availability. |
| Links | `hyperlink`, `copyElementLink`, `linkToElement` | Native link editor, element target picker, clipboard, URL/deep-link generation, and resolver. Upstream `copyElementLink` catches host errors; a host proxy alone cannot prevent false success. |
| Collaboration | `goToCollaborator` | Needs a configured collaboration session plus remote state/follow transport. Mark unavailable when no backend exists; do not advertise an implemented action merely because its source is registered. |

## Findings and fixes

The initial bridge had several concrete failures that a registry smoke test would miss:

1. Recreating `selectedElementIds` and clearing `selectedGroupIds` broke group/ungroup and `AppWrap` restoration. The engine now derives source group state and preserves selection identity; the regression passes.
2. `copyText` started an unawaited browser clipboard promise, returned success, then rejected because no browser document existed. Native text/image clipboard payload adapters now return explicit data; the regression passes. Real OS clipboard and cross-application behavior still need native acceptance.
3. Missing host methods on duplication, deselection, finalization, and navigation require real session state or explicit host effects. A strict host proxy makes missing method reads fail, but cannot catch effects performed only through global stores or errors swallowed by upstream actions.
4. Export actions changed flags without changing output. Native exports now consume upstream export config, including embedded-scene opt-in; artifact-level regressions pass.
5. Full runtime `AppState` contained viewport dimensions omitted by upstream defaults. Treating these as unknown extensions persisted them and dirtied otherwise unchanged documents. Serialization now excludes those known runtime fields while preserving actual extension data.
6. Navigation/selection dirtiness and zero-zoom validation have regression tests. Their current test result, rather than successful dispatch, is the acceptance criterion.
7. Discovery must include all 101 declared names with truthful capability status. Missing native effects should fail explicitly and leave document/selection/history unchanged. Context eligibility is separate from implementation availability.

## Render and data review

Native layer generation calls the actual upstream static renderer with full scene maps. Bound labels paint in their container layer; their standalone layer is skipped, matching source behavior. Embeds paint last. Layer hashes include the element, bound label, containing frame, relevant group membership, theme, frame settings, background-dependent arrow label masking, and referenced image content. Unrelated scene edits do not invalidate every layer.

Layer bounds use upstream transformed/common bounds plus stroke padding. Actual clipping is emitted by upstream Canvas2D into SVG and tested at pixels inside/outside a frame. SVG text is converted to paths with pinned upstream fonts. Image bytes are embedded, and image changes invalidate decoded data. This avoids a second drawing or geometry implementation.

The GPUI renderer classifies simple path layers for native vector paint; clips, images, and composite effects use resvg. It must preserve SVG order/transforms and must surface unsupported rendering or allocation errors. Rust tests cover path transforms/even-odd fill/dashed strokes, fallback classification, and bounded tile allocation. These tests do not replace a native-window comparison at several zoom/DPI levels, including cropped images, translucent groups, frame labels, rough strokes, and bound arrow labels.

`renderLayers` currently uses the exporting renderer path. Any editor-only visuals, particularly uncropped image previews while cropping, require explicit native handling and comparison with upstream. Selection handles, snap guides, editors, links, and live embeds are separate host surfaces.

JSON, editable SVG/PNG, and libraries use upstream migration/serialization and reject unsupported element types before replacement. Unknown element/document/app-state extensions are retained. Each action result must carry its files into the authoritative document; source `replaceFiles` semantics must be respected. Save/export errors must preserve the previous scene and report useful failure details.

## Action data examples

`run_action` forwards upstream form data, so data must match the source action rather than an invented generic style schema:

```json
{"name":"changeStrokeColor","data":{"color":"#ff0000"}}
{"name":"changeStrokeWidth","data":"medium"}
{"name":"changeFontFamily","data":{"currentItemFontFamily":6,"currentHoveredFontFamily":null}}
{"name":"changeArrowhead","data":{"position":"end","type":"triangle"}}
{"name":"changeExportScale","data":2}
```

Named semantic commands remain preferable where their input schema is stronger. Source signature changes are part of upstream-update review; a generic `unknown` action payload does not provide that validation by itself.
