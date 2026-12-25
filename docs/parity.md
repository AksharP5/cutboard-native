# What differs from Excalidraw

Cutboard is a port of Excalidraw at the commit pinned in `upstream/excalidraw` ([c2afe49b0](https://github.com/excalidraw/excalidraw/commit/c2afe49b0c37eef1983e65fc6a4a15d873a1fd0c) of 2026-12-22). It should do the same with the same input. If it does something else and that is not listed here, it is a bug.

## How this is checked

- **The editor.** Upstream's real `App` runs through scripted and random sessions, and through its own tests. The Blood editor gets the same input and has to end every step with the same elements, state and undo history.
- **Geometry, text, files and exports.** Upstream's functions and Chromium write down their answers for thousands of inputs. The Blood tests compare with those.
- **Pictures.** The canvas is compared with Skia's, and the interface with captures of the real app, light and dark.
- **The program.** `scripts/e2e` uses the real window on Linux with a mouse and a keyboard.

[Architecture](architecture.md#replaying-upstream) says how to run and record these.

## Left out

- Everything that needs a server: live collaboration, share links, Excalidraw+, AI, publishing a library.
- What only makes sense for a page that embeds Excalidraw: its React props, custom tools and slots.

## Not checked yet

- Windows and macOS have had much less use than Linux: see [Windows and macOS](#windows-and-macos).
- Screen readers. The interface keeps a list of its controls with their names and roles, but no system can read it yet.
- Real pens, tablets and touchscreens. Their input is tested with recorded events only.

## Windows and macOS

CI installs each build on Windows Server 2025 and macOS 15 and uses it there with a mouse and a keyboard. [Building Cutboard](building.md#on-a-real-desktop) lists the steps. Beyond those, this was tried by hand on Windows Server 2025, with a screen of 1280 x 800 and no graphics card:

- A Japanese input method, text from Notepad, a picture into Paint, and a picture and a drawing dropped from the Explorer.
- Scaling of 150% and 200%, two strokes of the pen of more than a thousand points, `cutboard` in a new terminal, and the uninstaller, which leaves drawings and settings.

Known to differ on macOS: after Cmd+Shift+G, "Go to folder", in a panel for files, Enter doesn't press Save or Open. Click it. TextEdit's panel does take Enter then, so this is about how SDL shows the panel.

Known to differ on Windows: the first press ever in a web page of a drawing may not give it the keyboard. Press again. It comes from WebView2 setting up its new profile and doesn't happen after that.

Not tried:

- Windows 10 and 11 themselves, a graphics card, larger screens, several screens, touch.
- On macOS: a Retina screen, an input method, dropping files, the clipboard of other apps such as Preview, and a double-click in the Finder itself. CI opens files with `open`, which sends the same event.
- What SmartScreen and Gatekeeper say about a downloaded copy.
- Getting a library from the libraries website.

## Drawing

The recorded suites in `app/editor/fixtures` compare the headless Blood editor with the real `App`; [the architecture](architecture.md) describes them. These differences are deliberate:

- When the window regains the keyboard during a drag, upstream may show the cursor of an element that is no longer there, until the mouse moves: its last hit test is kept although the element has moved. Cutboard looks again.
- Frame names are hit on the canvas, where upstream has HTML over it.
- What a browser's text area does by itself is not in the recordings: the caret by mouse and keys, word and line movement, undo while typing, input methods, and the view following the caret. `app/typeface` compares caret places and word movement with Chromium; the rest has tests of its own in `text_editing_tests.blood` and is not compared with a browser.
- A right click on the text being edited does nothing. Upstream shows the browser's own menu there.
- Dropping text onto the text being edited, and dragging a selection within it, are missing.
- The selection in the text being edited is a translucent box in the selection colour of the theme, not in the browser's own colours.
- Saving goes to the file that was opened without asking again. Upstream loses the handle of an opened `.excalidraw` file in `normalizeFile` and asks for a place.
- A "save as" that fails says why. Upstream only writes it to the console.
- A dropped PNG or SVG with a drawing in it that can't be read shows `alerts.couldNotLoadInvalidFile`. Upstream throws that error where nothing catches it. A library file that is no JSON shows "Invalid library" rather than the words of JavaScript's parser.
- Pictures too large for a drawing become smaller PNG files, apart from JPEG and WebP, which keep their type. Upstream leaves the type to what the browser can write.
- While files are dragged over the window, `Editor.file_drag` can't say whether they are pictures: the system tells their kind only when they are dropped. So the message that dropping replaces the drawing also shows over pictures and text, where upstream shows none.
- Selecting groups and leaving them again makes an undo step upstream that changes nothing. Cutboard makes none.
- The first move that pulls the last segment of some elbow arrows fails upstream with "The first and last segments cannot be fixed", and the next one works. Cutboard's first move works.
- When editing a line's points is switched on while an empty text is edited, which only a program can do, upstream deletes the text and then puts it back. Cutboard leaves it deleted.
- Flowchart nodes that are shown but not added yet move the view to fit their arrows too, whose hand-drawn look is random. A recording has the seeds of these only once they are added, so its scroll may differ by a fraction of a pixel.
- An arrow whose points are open stays open while its label is edited, and upstream then finishes it over and over on a timer. Cutboard finishes it once per event, with the same result.
- Left out: scroll bars, collaboration, custom tools and the props of a host page, `goToCollaborator`, `createContainerFromText`, `elementStats`, and the experimental `COMPLEX_BINDINGS`.

## Numbers: the last digit

The reference is Chrome. 40,000 inputs to each of 22 `Math` functions gave the same bits in Chrome 155, Chromium 158 and Node 27, all on Linux arm64. `geo.js` gives those bits for `sin`, `cos`, `tan`, `asin`, `acos`, `atan2` and `hypot` on all values in `app/geo/fixtures/maths.json`. Known to differ, always by one in the last place:

- `Math.atan`: 2 of 1,844 values. Chrome's own is not the nearest double there; ours is.
- `**` and `Math.pow`: 2 of 836 values, and 7 of 2,349 cubes. Chrome takes these from the C library of the system it runs on, so it differs from itself between systems.
- `Math.log10`, used by the zoom of the wheel and by radar charts: 2 of 1,249 values.

Unverified: Chrome on x86, macOS and Windows. Fixtures of `history`, the `model_basics`, `model_scene`, `data-library`, `raster`, `render-decode` and `mermaid` suites are recorded in Bun or a browser; their tests pass with the new numbers.

## Files

Upstream is a web page that keeps one drawing in the browser. Cutboard's window has a file, so:

- Opening, starting anew and closing ask only when there is unsaved work. Upstream asks before it replaces any drawing that isn't empty.
- The untitled drawing saves itself. Saving it under a name moves its copy to the backups, and the next untitled drawing is empty.
- A file that another program changed is noticed when the window gets the keyboard back or saves, not while it is in the background.
- On Linux, text selected in the drawing isn't put in the primary selection, and the middle button doesn't paste into it. Upstream pans with that button too, but a browser fills the primary selection.
- Two presses are a double press by when Cutboard handles them, upstream by when they were made. That differs only when a frame between them takes long.
- Agents and windows find each other through a folder under `HOME` alone, never `XDG_RUNTIME_DIR`. A home folder shared by several computers therefore shares that folder too; this has not been tried.

## Interface

The tests compare the dialogs, the sidebar and the overlays with captures of the real app at the pinned commit. These differences are deliberate:

- Left out: Excalidraw+, sharing, live collaboration, signing up, everything that uses AI, publishing a library, and Help's links to websites. The Mermaid dialog therefore has upstream's title for when AI is off, where the captures have tabs.
- The menu button has a dot while the drawing has changes that are not in its file. A web page has no file, so upstream has no sign for this.
- A library from a link is added after a question, as upstream does, but in a dialog of the app and not of the browser. There is none if the libraries page was opened from this window. The website returns to `cutboard-native://library`, which the installed app registers; the window that was used last gets the library.
- The sheets of paper over a file that is being dropped stand still. Upstream moves them for as long as the file is there.
- Code for a Mermaid diagram is set in Cascadia, reads from left to right in every language, and has undo, indentation and colors, but not the other keys of CodeMirror, such as those for comments.
- The arrow for Enter is not in the fonts, so shortcuts say "Enter".

Not compared with upstream: the dialogs, the sidebar and the phone layout from right to left. There are captures only of the menus and the styles panel.
