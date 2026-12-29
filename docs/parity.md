# What differs from Excalidraw

Cutboard is a port of Excalidraw at the commit pinned in `upstream/excalidraw` ([65d0ecd90](https://github.com/excalidraw/excalidraw/commit/65d0ecd9010eb5aaba3e504ca7c5bf851e36489e) of 2026-12-27). It should do the same with the same input. If it does something else and that is not listed here, it is a bug.

## How this is checked

- **The editor.** Upstream's real `App` runs through scripted and random sessions, and through its own tests. The Blood editor gets the same input and has to end every step with the same elements, state and undo history.
- **Geometry, text, files and exports.** Upstream's functions and Chromium write down their answers for thousands of inputs. The Blood tests compare with those.
- **Pictures.** The canvas is compared with Skia's, and the interface with captures of the real app, light and dark.
- **The program.** `scripts/e2e` uses the real window with a mouse and a keyboard: at length on Linux, and in eight steps on Windows and macOS in CI.
- **Sound.** On Linux x86-64 and ARM64, `scripts/e2e/audio.py` checks the page IDs in `browser_audio` against samples recorded from a private PulseAudio sink during playback, mute, unmute and stop.
- **Files in web pages.** On Debian 13 x86-64 with the WebKitGTK 2.52.6 sandbox active, the web demo uploaded two files, cancelled a download and saved another at the chosen path. The test uses SDL with a stand-in for Zenity. Where the kernel blocks the sandbox at startup, Cutboard retries without it.

[Architecture](architecture.md#replaying-upstream) says how to run and record these.

## Left out

- Everything that needs a server: live collaboration, share links, Excalidraw+, AI, publishing a library. "Convert to code" on an AI frame is here: the agent of the person writes the page, and can be stopped with a button that upstream doesn't have.
- What only makes sense for a page that embeds Excalidraw: its React props, custom tools and slots.

## Not checked yet

- Windows and macOS have had much less use than Linux: see [Windows and macOS](#windows-and-macos).
- The packaged app exposes interface controls, labels, focus, state and button actions through AT-SPI, Windows UI Automation and macOS Accessibility. The tests use these APIs directly. Spoken output and navigation with a screen reader still need hands-on checks. Shapes on the canvas and caret positions inside text are not exposed.
- Real pens, tablets and touchscreens. Their input is tested with recorded events only.

## Windows and macOS

CI installs each build on Windows Server 2025 and macOS 15 and uses it there with a mouse and a keyboard. [Building Cutboard](building.md#on-a-real-desktop) lists the steps. Beyond those, this was tried by hand on Windows Server 2025, with a screen of 1280 x 800 and no graphics card:

- A Japanese input method, text from Notepad, a picture into Paint, and a picture and a drawing dropped from the Explorer.
- Scaling of 150% and 200%, two strokes of the pen of more than a thousand points, `cutboard` in a new terminal, and the uninstaller, which leaves drawings and settings.

Known to differ on macOS: after Cmd+Shift+G, "Go to folder", in a panel for files, Enter doesn't press Save or Open. Click it. TextEdit's panel does take Enter then, so this is about how SDL shows the panel.

On macOS and Windows an agent can `inspect` an embedded page, `restart` it, show it `fullscreen` and make pages silent. `pointer`, `key`, `scroll`, `ime`, `screenshot` and `choose` answer `NOT_SUPPORTED`: the system's web views take input only through the window, where it would move the person's focus. CI does this on both.

On macOS, web pages in a drawing don't correct spelling while you type. The system's bubble for it stops the whole window until it is answered.

Not tried:

- Windows 10 and 11 themselves, a graphics card, larger screens, several screens, touch.
- On macOS: a Retina screen, an input method, dropping files, the clipboard of other apps such as Preview, and a double-click in the Finder itself. CI opens files with `open`, which sends the same event.
- What SmartScreen and Gatekeeper say about a downloaded copy.
- Getting a library from the libraries website.

## Drawing

The recorded suites in `app/editor/fixtures` compare the headless Blood editor with the real `App`; [the architecture](architecture.md) describes them. These differences are deliberate:

- When the window regains the keyboard during a drag, upstream may show the cursor of an element that is no longer there, until the mouse moves: its last hit test is kept although the element has moved. Cutboard looks again.
- Frame names are hit on the canvas, where upstream has HTML over it.
- A right click on a selected element in view mode deselects and selects it again. The recorder's jsdom gives React no time between the two, so there it ends deselected; one random case in 284 has it.
- While a text is resized, the styles panel shows its font size as it changes. Upstream's panel keeps the size of the first move until the button is let go.
- The search panel looks again after every change of the drawing. Upstream misses changes that do not replace its list of elements, like a nudge, and after the others forgets which match was in focus. Words typed before the panel is closed are not looked for once it is.
- What a browser's text area does by itself is recorded from the real `App` in Chrome 155 on Linux (`oracle/editor/text-area.ts`): the caret by keys and mouse, deleting, undo while typing, the clipboard and input methods. Not compared: the keys of macOS and Windows, and the view following the caret, which have tests of their own in `text_editing_tests.blood`.
- Undo in the text being edited keeps working after Tab, shift+Tab and a pasted tab. Upstream sets the value of the text area for those, after which the browser can't undo anything before them. Undoing what an input method wrote leaves the caret there, where Chrome selects as many of the characters behind it as were written. A composition that was given up is no step of undo, where Chrome has one that changes nothing.
- Ctrl+Left goes back over a line break in the text being edited. In upstream's text area Chrome stays at the start of a line that has text.
- The text being edited has each paragraph in the direction of the whole text, as the drawing shows it once it is finished. Upstream's text area gives every paragraph its own, so a paragraph in the other direction moves when editing ends there.
- After an undo Chrome at times loses the caret of its text area and puts it at the start. Cutboard puts it where the undone edit was. Shift and a click behind the end of a wrapped line, right before a word selected with a double click, keep that word selected, where Chrome drops the selection. The last pixel of a line belongs to the line below in Chrome where that has letters of a taller fallback font.
- A click next to a number inside right-to-left text can put the caret on the other side of the number than Chrome does.
- Words of Chinese, Japanese, Thai and other scripts without spaces are not told apart, as that takes a dictionary, which Chrome has: Ctrl with an arrow and a double click take a whole run of such a script.
- The first text of a script waits until the installed fonts have been searched for it, so it is as wide as its font. A window that opens a drawing with sticky notes in such a script searches before it shows them. Not searched for beforehand: the drawing inside a PNG or SVG file, and sticky notes put in from a library.
- Right-clicking a text being edited opens Cutboard's menu with Undo, Redo, Cut, Copy, Paste and Select all. Undo and Redo use the text field's history until editing ends. Upstream's browser menu also offers spelling tools. As on Linux, a right click beside the selection moves the caret on every system.
- Text dropped onto the text being edited, and a selection dragged within it, go nowhere, in upstream as here: its `App` cancels every `dragover` and `drop`. Pressing on the selection keeps it until the button is let go, as in Chrome. Upstream makes a page of a dropped address there; for one dragged out of the text itself, Cutboard doesn't.
- The selection in the text being edited is a translucent box in the selection colour of the theme, not in the browser's own colours.
- Saving goes to the file that was opened without asking again. Upstream loses the handle of an opened `.excalidraw` file in `normalizeFile` and asks for a place.
- Cutboard refuses to open or import a file if restoring it would discard an unknown element type or an element with unreadable data. In-memory drawings without a path keep upstream’s best-effort recovery. Extra properties on known shapes survive a save.
- A "save as" that fails says why. Upstream only writes it to the console.
- A dropped PNG or SVG with a drawing in it that can't be read shows `alerts.couldNotLoadInvalidFile`. Upstream throws that error where nothing catches it. A library file that is no JSON shows "Invalid library" rather than the words of JavaScript's parser.
- Pictures too large for a drawing become smaller PNG files, apart from JPEG and WebP, which keep their type. Upstream leaves the type to what the browser can write.
- While files are dragged over the window, `Editor.file_drag` can't say whether they are pictures: the system tells their kind only when they are dropped. So the message that dropping replaces the drawing also shows over pictures and text, where upstream shows none.
- Upstream remembers a group that is no longer selected as `false`. Selecting groups and leaving them again therefore makes an undo step that changes nothing, and duplicating copies elements of such a group too, deleted ones among them. Cutboard does neither.
- The first move that pulls the last segment of some elbow arrows fails upstream with "The first and last segments cannot be fixed", and the next one works. Cutboard's first move works.
- When editing a line's points is switched on while an empty text is edited, which only a program can do, upstream deletes the text and then puts it back. Cutboard leaves it deleted.
- Flowchart nodes that are shown but not added yet move the view to fit their arrows too, whose hand-drawn look is random. A recording has the seeds of these only once they are added, so its scroll may differ by a fraction of a pixel.
- An arrow whose points are open stays open while its label is edited, and upstream then finishes it over and over on a timer. Cutboard finishes it once per event, with the same result.
- Cutboard enables Excalidraw's optional canvas scrollbars. Dragging one moves the view along that axis and leaves the active tool and selection in place.
- Left out: collaboration, custom tools and the props of a host page, `goToCollaborator`, `createContainerFromText`, `elementStats`, and the experimental `COMPLEX_BINDINGS`.
- Hand-drawn fill lines that stick out of a shape are drawn whole. Upstream's canvas cuts them off 20 pixels from the shape, at the edge of the bitmap it keeps for each element. Its exports don't.
- On Linux, colour fields in web pages open the GTK picker. On WebKitGTK 2.52.6, clicking the same field again after closing the picker can take a second click. This also happens in a standalone WebKit view with a custom chooser.

## Numbers: the last digit

The reference is Chrome. 40,000 inputs to each of 22 `Math` functions gave the same bits in Chrome 155, Chromium 158 and Node 27, all on Linux arm64. `geo.js` gives those bits for `sin`, `cos`, `tan`, `asin`, `acos`, `atan2` and `hypot` on all values in `app/geo/fixtures/maths.json`. Known to differ, always by one in the last place:

- `Math.atan`: 2 of 1,844 values. Chrome's own is not the nearest double there; ours is.
- `**` and `Math.pow`: 2 of 836 values, and 7 of 2,349 cubes. Chrome takes these from the C library of the system it runs on, so it differs from itself between systems.
- `Math.log10`, used by the zoom of the wheel and by radar charts: 2 of 1,249 values.

Unverified: Chrome on x86, macOS and Windows. Fixtures of `history`, the `model_basics`, `model_scene`, `data-library`, `raster` and `render-decode` suites are recorded in Bun or a browser; their tests pass with the new numbers.

## Pictures: the last pixels

The running app was compared with upstream's in Chrome 155 on Linux, with hinting off: 25 states of three drawings, dark at 1x and light at 2x. What is left differs along edges only:

- Images are scaled down from the copy Chrome takes, and halving an even size gives Chrome's bytes. A size that is odd after a halving is averaged differently, and Chrome cuts a cropped image out before it halves it, where Cutboard halves the whole image.
- Chrome uses the font settings of the system, which on many Linux systems stretch letters to whole pixels. Cutboard never does.
- During a pen stroke, Cutboard repaints the area around the tip. Compared with a full repaint at each of 4,160 samples on Linux x86-64, the largest difference was one level out of 255 per channel. This covered constant and variable width strokes at display scales from 1 to 2.

## Files

Upstream is a web page that keeps one drawing in the browser. Cutboard's window has a file, so:

- Opening, starting anew and closing ask only when there is unsaved work. Upstream asks before it replaces any drawing that isn't empty.
- The untitled drawing saves itself. Saving it under a name moves its copy to the backups, and the next untitled drawing is empty.
- The window title and `get_state` show unsaved edits to a named drawing as soon as they are committed. Recovery copies still wait for a pause in editing.
- A file that another program changed is noticed when the window gets the keyboard back or saves, not while it is in the background.
- If an imported drawing or an external edit reuses a file ID for a different picture, Cutboard gives the incoming picture a new ID. Undo can still bring back the old picture.
- A zero-byte file can start a new drawing. `inspect_file` and `import_file` reject it. To import a blank drawing, use a valid file with an empty elements list. If another program truncates an open file or leaves it half written, Cutboard keeps showing the last drawing and checks again when the file changes. Saving over the external change still asks for confirmation.
- On Linux, the wheel button pastes what was selected last, as a browser does, but only text. A picture or HTML that another program offers that way is not pasted.
- Agents and windows find each other through a folder under `HOME` alone, never `XDG_RUNTIME_DIR`. A home folder shared by several computers therefore shares that folder too; this has not been tried.

## Interface

The tests compare the dialogs, the sidebar and the overlays with captures of the real app at the pinned commit. These differences are deliberate:

- Left out: Excalidraw+, sharing, live collaboration, signing up, everything that uses AI, publishing a library, and Help's links to websites. The Mermaid dialog therefore has upstream's title for when AI is off, where the captures have tabs.
- The menu button has a dot while the drawing has changes that are not in its file. A web page has no file, so upstream has no sign for this.
- The sidebar has two more tabs, which the command palette opens too. Assets finds logos and pictures, and keeps those that were used. Pages lists the drawings in the folder of the open one, opens them and makes new ones. Upstream has no such things.
- The menu and the command palette have "New project" and "Open project". A project is a folder of drawings.
- A library from a link is added after a question, as upstream does, but in a dialog of the app and not of the browser. There is none if the libraries page was opened from this window. The website returns to `cutboard-native://library`, which the installed app registers; the window that was used last gets the library.
- The sheets of paper over a file that is being dropped stand still. Upstream moves them for as long as the file is there.
- The Mermaid editor uses Cascadia and reads left to right. Alt+Up/Down moves lines. Add Shift to copy them. Ctrl+[ and Ctrl+] change indentation, Ctrl+Shift+K deletes lines and Alt+L selects them. On macOS use Command in place of Ctrl and Ctrl+L to select lines. CodeMirror's multiple cursors and syntax navigation are missing.
- The arrow for Enter is not in the fonts, so shortcuts say "Enter".
- The arrows in the line of hints come from another font than upstream's, which takes them from the system.
- The translated "Full screen" button beside a generated page activates it once the web view accepts. Until the page has been laid out for the larger window, its old picture is shown enlarged.

Not compared with upstream: the dialogs, the sidebar and the phone layout from right to left. There are captures only of the menus and the styles panel.
