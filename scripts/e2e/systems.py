"""Uses Cutboard on a real Windows or macOS desktop as a person does: mouse, keyboard, clipboard, dialogs, other programs.

    python scripts/e2e/systems.py PROGRAM [--shots FOLDER] [--only NAME]

The program has to be installed for the step `file_manager`. It takes over the mouse, the keyboard and the clipboard of the desktop it runs on, so only run it on a computer that nobody is
using, such as a CI runner. Drawings and settings go to a temporary folder. `draw.py` and `documents.py` do the same on Linux.
"""

import argparse
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import traceback
import unicodedata
import zlib
from pathlib import Path

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8", errors="replace")
if sys.platform == "win32":
    import windows as system
else:
    import macos as system


def png(width, height, color):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    rows = (b"\0" + bytes(color) * width) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def wait_for(ready, what, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if found := ready():
            return found
        time.sleep(0.05)
    raise TimeoutError(f"no {what} after {seconds} s")


class Hands(system.Hands):
    def glide(self, x, y, steps=10, pause=0.012):
        x0, y0 = self.at
        for i in range(1, steps + 1):
            self.move(x0 + (x - x0) * i / steps, y0 + (y - y0) * i / steps)
            time.sleep(pause)

    def drag(self, start, *stops, button=system.LEFT):
        self.move(*start)
        time.sleep(0.05)
        self.button(True, button)
        time.sleep(0.05)
        for stop in stops:
            self.glide(*stop)
        time.sleep(0.05)
        self.button(False, button)
        time.sleep(0.1)

    def click(self, x, y, button=system.LEFT, times=1):
        self.move(x, y)
        time.sleep(0.05)
        for _ in range(times):
            self.button(True, button)
            time.sleep(0.03)
            self.button(False, button)
            time.sleep(0.05)
        time.sleep(0.05)

    def key(self, chord, pause=0.08):
        """Presses a key such as `r`, `Escape` or `cmd+shift+z`, where `cmd` is Ctrl on Windows."""
        *held, name = chord.split("+")
        held = [system.COMMAND if h == "cmd" else h for h in held]
        for each in held:
            self.press(each)
        self.press(name)
        self.press(name, False)
        for each in reversed(held):
            self.press(each, False)
        time.sleep(pause)

    def type(self, text):
        for c in text:
            if c in system.SCANS:
                self.key(c, 0.015)
            elif c == " ":
                self.key("Space", 0.015)
            elif c == "\n":
                self.key("Enter", 0.015)
            elif c in system.SHIFTED:
                self.key(f"shift+{system.SHIFTED[c]}", 0.015)
            elif c.isascii() and c.isupper():
                self.key(f"shift+{c.lower()}", 0.015)
            else:
                self.character(c)
                time.sleep(0.015)


class App:
    """The program with one drawing. Positions are in logical pixels of the window."""

    def __init__(self, program, folder, shots, *arguments, home=True, at=(10, 30, 1000, 660)):
        self.path, self.folder, self.shots, self.hands = Path(program), Path(folder), Path(shots), Hands()
        self.env = os.environ | ({"CUTBOARD_HOME": str(self.folder / "home")} if home else {})
        self.log = open(self.folder / f"program-{time.monotonic_ns()}.log", "w+")
        self.program = subprocess.Popen([str(self.path), *map(str, arguments)], env=self.env | {"SDL_EVENT_LOGGING": "1"}, cwd=self.folder, stdout=self.log, stderr=self.log)
        wait_for(self.window, "window", 10)
        if at:
            system.place(self.window(), *at)
        time.sleep(1)
        # On the title bar: a program that another one starts isn't always given the keyboard.
        self.click(300, -12)
        time.sleep(0.5)

    def window(self):
        return next((w for w in system.windows() if w.pid == self.program.pid and w.width > 200 and w.kind != "#32770"), None)

    def on_screen(self, x, y):
        w = self.window()
        return w.x + x * w.scale, w.y + y * w.scale

    def click(self, x, y, **more):
        self.hands.click(*self.on_screen(x, y), **more)

    def drag(self, *stops, **more):
        start, *rest = [self.on_screen(*s) for s in stops]
        self.hands.drag(start, *rest, **more)

    def pixel(self, x, y):
        x, y = self.on_screen(x, y)
        return system.look(round(x), round(y), 1, 1).pixel(0, 0)

    def shot(self, name):
        system.look().save(self.shots / f"{name}.png")

    def call(self, *words, file=None, stdin=None):
        """The command line, which reaches the window that has the drawing open."""
        named = ["--file", str(file)] if file else []
        program = self.path.with_suffix(".com") if sys.platform == "win32" else self.path
        return subprocess.run([str(program), *named, *words], env=self.env, cwd=self.folder, input=stdin, capture_output=True, text=True, encoding="utf-8", timeout=30)

    def elements(self, file=None):
        done = self.call("scene", file=file)
        assert done.returncode == 0, done.stderr
        return json.loads(done.stdout)["elements"]

    def save(self, path=None):
        self.hands.key("cmd+s")
        if path:
            wait_for(lambda: system.file_dialog(self.program.pid), "file dialog")
            time.sleep(1)
            system.answer_dialog(self.hands, path, self.program.pid)
            self.file = Path(path)
        wait_for(self.file.exists, self.file.name)
        time.sleep(0.5)
        return [e for e in json.loads(self.file.read_text("utf-8"))["elements"] if not e.get("isDeleted")]

    def end(self):
        if self.program.poll() is None:
            system.kill(self.program.pid)
        self.program.wait(10)
        self.log.flush()
        return Path(self.log.name).read_text("utf-8", "replace")

    def quit(self):
        system.ask_to_close(self.window())
        return self.program.wait(15)


SHAPES = {"r": "rectangle", "d": "diamond", "o": "ellipse", "a": "arrow", "l": "line"}


def near(got, want, off=2):
    return all(abs(g - w) <= off for g, w in zip(got, want, strict=True))


def write(path, *elements):
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": elements, "appState": {}, "files": {}}), "utf-8")
    return path


def box(name, x=300, y=200, **more):
    return {"id": name, "type": "rectangle", "x": x, "y": y, "width": 200, "height": 100, "seed": 1, "version": 1, "versionNonce": 1} | more


def draws(start, folder):
    """Every tool with the mouse and shortcuts, typing, saving with the system's dialog, and opening the file again."""
    a = start()
    h = a.hands
    a.click(500, 540)
    for i, key in enumerate(SHAPES):
        h.key(key)
        a.drag((260 + i * 140, 140), (360 + i * 140, 220))
        h.key("Escape")
    h.key("p")
    a.drag((260, 280), (300, 340), (340, 280), (380, 340))
    h.key("Escape")
    h.key("t")
    a.click(450, 310)
    time.sleep(0.3)
    h.type("Hello, Cutboard! (1+2) é 日本 😀")
    h.key("Escape")
    h.key("Escape")
    h.key("f")
    a.drag((520, 390), (820, 540))
    h.key("Escape")
    a.shot("tools")
    # A space and letters outside ASCII, which every part of the way has to keep.
    made = a.save(folder / "Drawing é one.excalidraw")
    a.shot("saved")
    assert unicodedata.normalize("NFC", a.window().title) in ("Drawing é one.excalidraw - Cutboard", ""), a.window().title
    kinds = [e["type"] for e in made]
    assert kinds == [*SHAPES.values(), "freedraw", "text", "frame"], kinds
    first = made[0]
    for i, e in enumerate(made[:5]):
        assert near((e["x"] - first["x"], e["y"] - first["y"], e["width"], e["height"]), (i * 140, 0, 100, 80)), e
    assert made[6]["text"] == "Hello, Cutboard! (1+2) é 日本 😀", made[6]["text"]
    for _ in range(3):
        h.key("cmd+z")
    fewer = len(a.save())
    h.key("cmd+shift+z")
    h.key("cmd+shift+z")
    h.key("cmd+shift+z")
    assert fewer < 8 and len(a.save()) == 8, fewer
    assert a.quit() == 0
    again = start(a.file)
    again.shot("opened-again")
    assert [e["id"] for e in again.elements(a.file)] == [e["id"] for e in made]
    assert again.quit() == 0


def accessibility(start, folder):
    """Select a tool through the system accessibility API, then draw with it."""
    a = start()
    system.press_rectangle(a.window())
    a.drag((360, 260), (560, 360))
    items = [e for e in a.elements() if not e.get("isDeleted")]
    assert len(items) == 1 and items[0]["type"] == "rectangle", items
    assert near((items[0]["width"], items[0]["height"]), (200, 100)), items
    a.shot("accessible-tool")


def clipboard(start, folder):
    """Text and pictures to and from other programs."""
    a = start()
    h = a.hands
    a.click(500, 540)
    system.copy("text", "From elsewhere: é 日本")
    h.key("cmd+v")
    time.sleep(0.8)
    a.click(200, 480)
    system.copy("PNG", png(120, 90, (25, 113, 194)))
    h.move(*a.on_screen(700, 300))
    h.key("cmd+v")
    time.sleep(1.2)
    a.shot("pasted")
    [text, picture] = a.elements()
    assert text["text"] == "From elsewhere: é 日本", text
    assert picture["type"] == "image" and near((picture["width"], picture["height"]), (120, 90)), picture
    h.key("cmd+a")
    h.key("cmd+c")
    time.sleep(0.5)
    assert "From elsewhere" in (system.copied("text") or ""), system.copied("text")
    h.key("shift+alt+c")
    copied = wait_for(lambda: system.copied("PNG"), "picture on the clipboard")
    assert copied.startswith(b"\x89PNG"), copied[:20]


def word_selection(start, folder):
    """Select and copy the final word of a Chinese phrase with no spaces."""
    words = json.loads((Path(__file__).resolve().parents[2] / "app/cutboard/fixtures/dictionary.json").read_text("utf-8"))[0]
    phrase = "".join(words)
    a = start()
    h = a.hands
    a.click(500, 540)
    h.key("t")
    a.click(400, 300)
    system.copy("text", phrase)
    h.key("cmd+v")
    wait_for(lambda: any(e.get("text") == phrase for e in a.elements()), "Chinese text")
    h.key("shift+alt+Left" if sys.platform == "darwin" else "shift+ctrl+Left")
    h.key("cmd+c")
    wait_for(lambda: system.copied("text") == words[-1], "last word on the clipboard")
    selected = system.selected_text(a.window())
    assert selected == words[-1], selected
    a.shot("word-selection")


def keeps_work(start, folder):
    """Closing asks about unsaved work, and the work of a program that was killed comes back."""
    path = write(folder / "work.excalidraw", box("a"))
    a = start(path)
    a.hands.key("r")
    a.drag((600, 200), (700, 300))
    time.sleep(0.3)
    before = a.pixel(100, 500)
    system.ask_to_close(a.window())
    wait_for(lambda: a.pixel(100, 500) != before, "question")
    a.shot("question")
    a.hands.key("Escape")
    wait_for(lambda: a.pixel(100, 500) == before, "canvas after the question")
    time.sleep(1.5)
    system.kill(a.program.pid)
    a.program.wait(10)
    assert len(json.loads(path.read_text("utf-8"))["elements"]) == 1
    again = start(path)
    again.shot("recovered")
    assert len(again.elements(path)) == 2


def agents(start, folder):
    """The command line and an MCP client change the drawing in the open window."""
    path = write(folder / "Agent é.excalidraw", box("a"))
    a = start(path)
    # Any mix of capitals names the same file, and on a Mac either way to write the accent.
    for name in (path.name.upper(), path.name.lower(), *([unicodedata.normalize("NFD", path.name)] if sys.platform == "darwin" else [])):
        found = a.call("ping", file=path.with_name(name))
        assert found.returncode == 0 and json.loads(found.stdout)["enginePid"] == a.program.pid, (name, found.stdout, found.stderr)
    red = {"type": "rectangle", "x": 600, "y": 200, "width": 200, "height": 100, "backgroundColor": "#ff0000", "fillStyle": "solid", "strokeColor": "#ff0000", "roughness": 0}
    asked = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "create_elements", "arguments": {"elements": [red]}}},
    ]
    done = a.call("mcp", file=path, stdin="".join(json.dumps(line) + "\n" for line in asked))
    assert done.returncode == 0 and '"isError":true' not in done.stdout and len(done.stdout.splitlines()) == 2, (done.stdout, done.stderr)
    said = a.call("text", '{"text":"From a script","x":300,"y":400}', file=path)
    assert said.returncode == 0, said.stderr
    time.sleep(0.7)
    a.shot("agents")
    screen = system.look(*(round(v) for v in a.on_screen(0, 0)), round(a.window().width), round(a.window().height)).bytes
    assert screen.count(b"\xff\x00\x00" * 40) > 10, "the window doesn't show what the agent drew"
    assert len(json.loads(path.read_text("utf-8"))["elements"]) == 1, "an open window saves only when it is asked to"
    a.hands.key("cmd+z")
    a.hands.key("cmd+z")
    assert len(a.elements(path)) == 1


def web_page(start, folder):
    """An embedded page is live: a click in its middle activates it, and the next ones and the keys are its own. An agent sees it too."""
    page = "<body style='margin:0;background:#d3f9d8'><input style='position:absolute;left:20px;top:20px;width:200px;height:30px' oninput=\"document.body.style.background='#ffd43b'\">"
    embed = box("page", 0, 0) | {"type": "iframe", "width": 600, "height": 400, "roughness": 0, "strokeColor": "transparent", "customData": {"generationData": {"status": "done", "html": page}}}
    path = write(folder / "page.excalidraw", embed)
    a = start(path)
    ui = json.loads(a.call("state", file=path).stdout)["ui"]
    x, y = ui["scrollX"], ui["scrollY"]
    shows = lambda color: near(a.pixel(x + 450, y + 300), color, 6)
    try:
        wait_for(lambda: shows((211, 249, 216)), "page")
        a.shot("page")
        # Chromium and WebKit ignore the pointer for a moment after they first show a page.
        time.sleep(2)
        a.click(x + 300, y + 200)
        time.sleep(0.6)
        a.click(x + 100, y + 37)
        a.hands.type("abc")
        wait_for(lambda: shows((255, 212, 59)), "what typing in the page does")
    finally:
        a.shot("page-typed")

    def agent(operation, **given):
        done = a.call("embed_browser", json.dumps({"id": "page", "operation": operation, "input": given}), file=path)
        return json.loads(done.stdout) if done.returncode == 0 else done.stderr

    # macOS offers to correct what was typed. Cutboard has to go on meanwhile.
    assert a.call("ping", file=path).returncode == 0
    seen = agent("inspect")
    assert seen["address"] == "data:text/html", seen
    assert 590 <= seen["width"] <= 600 and seen["height"] == 400 and any(c.get("value") == "abc" for c in seen["controls"]), seen
    assert "NOT_SUPPORTED" in agent("pointer", x=100, y=37)
    before = a.window()
    shown = agent("fullscreen", enabled=True)
    time.sleep(2)
    a.shot("page-fullscreen")
    assert shown["fullscreen"] is True and agent("inspect")["width"] > 900, shown
    assert agent("fullscreen", enabled=False)["fullscreen"] is False
    wait_for(lambda: agent("inspect")["width"] == seen["width"], "page back in the drawing")
    if sys.platform == "darwin":
        # WebKit moves the view to a separate Space. The drawing must keep its size and position.
        def restored():
            w = a.window()
            return w and near((w.x, w.y, w.width, w.height), (before.x, before.y, before.width, before.height))

        wait_for(restored, "window back at its original size and position")
        a.shot("page-restored")
    sound = a.call("browser_audio", '{"muted":true}', file=path)
    assert sound.returncode == 0 and json.loads(sound.stdout)["muted"] is True, sound.stderr
    # Recreate the web view while the element is out of sight. Inspection still uses its full layout.
    assert a.call("set_viewport", '{"scrollX":-5000}', file=path).returncode == 0
    agent("restart")
    hidden = agent("inspect")
    assert (hidden["width"], hidden["height"]) == (seen["width"], seen["height"]), hidden
    assert a.call("set_viewport", json.dumps({"scrollX": x}), file=path).returncode == 0
    wait_for(lambda: shows((211, 249, 216)), "page as it was at first")
    assert not any(c.get("value") for c in agent("inspect")["controls"]), "the page wasn't loaded again"
    a.hands.key("Escape")
    assert a.quit() == 0


def looks(start, folder):
    """A long stroke of the pen, dark mode, the sidebar, and a picture saved from the export dialog."""
    a = start()
    h = a.hands
    a.click(500, 540)
    h.key("p")
    spiral = [(500 + i * 0.18 * math.cos(i / 25), 350 + i * 0.18 * math.sin(i / 25)) for i in range(1200)]
    h.move(*a.on_screen(*spiral[0]))
    h.button(True)
    for point in spiral:
        h.move(*a.on_screen(*point))
        time.sleep(0.003)
    time.sleep(0.5)
    # Only the newest part is drawn while the pen moves. All of it is drawn again when it lifts, and must look the same.
    part = [round(v) for v in (*a.on_screen(270, 130), 460 * a.window().scale, 440 * a.window().scale)]
    held = system.look(*part).bytes
    h.button(False)
    time.sleep(0.8)
    lifted = system.look(*part).bytes
    a.shot("pen")
    apart = sum(abs(x - y) > 60 for x, y in zip(held, lifted, strict=True))
    assert apart < 60, f"{apart} colors differ after the pen lifts"
    h.key("Escape")
    h.key("shift+alt+d")
    wait_for(lambda: near(a.pixel(150, 500), (18, 18, 18), 3), "dark canvas")
    a.click(a.window().width / a.window().scale - 34, 34)
    time.sleep(0.8)
    a.shot("dark-sidebar")
    a.click(150, 500)
    h.key("shift+alt+d")
    h.key("cmd+shift+e")
    time.sleep(2.5)
    a.shot("export")
    screen = system.look()
    # The dialog's main button is the largest thing in this color.
    marked = [(i % screen.width, i // screen.width) for i in range(0, screen.width * screen.height, 7) if near(screen.bytes[i * 3 : i * 3 + 3], (105, 101, 219), 8)]
    x, y = marked[len(marked) // 2]
    row = sorted(px for px, py in marked if abs(py - y) < 4)
    h.click(row[len(row) // 2], y)
    wait_for(lambda: system.file_dialog(a.program.pid), "file dialog")
    time.sleep(1)
    picture = folder / "exported é.png"
    system.answer_dialog(h, picture, a.program.pid)
    wait_for(picture.exists, picture.name)
    time.sleep(1)
    assert picture.read_bytes().startswith(b"\x89PNG"), "not a PNG"


def file_manager(start, folder):
    """Drawings and a library opened as the Explorer and the Finder do, while the program isn't running and while it is."""
    green = {"fillStyle": "solid", "backgroundColor": "#b2f2bb"}
    red = {"fillStyle": "solid", "backgroundColor": "#ffc9c9"}
    known = {w.pid for w in system.windows()}
    fresh = lambda: [w for w in system.windows() if w.pid not in known and "cutboard" in (w.title + w.kind).lower()]
    # A drawing opens with its middle in the middle of the window.
    middle = lambda w: system.look(round(w.x + w.width / 2), round(w.y + w.height / 2), 1, 1).pixel(0, 0)
    try:
        for name, look, color in (("From outside é", green, (178, 242, 187)), ("Another", red, (255, 201, 201))):
            path = write(folder / f"{name}.excalidraw", box("a", **look))
            system.open_file(start.program, path, folder / "home")
            wait_for(lambda: any(near(middle(w), color, 6) for w in fresh()[:1]), f"window with {path.name}")
            system.look().save(start.shots / f"opened-{'first' if look is green else 'second'}.png")
        shapes = folder / "Shapes é.excalidrawlib"
        shapes.write_text(json.dumps({"type": "excalidrawlib", "version": 2, "source": "x", "libraryItems": [{"id": "i", "status": "unpublished", "created": 1, "elements": [box("item")]}]}), "utf-8")
        before = len(fresh())
        system.open_file(start.program, shapes, folder / "home")
        time.sleep(3)
        system.look().save(start.shots / "library-asks.png")
        assert len(fresh()) == before, [w.title for w in fresh()]
        Hands().key("Enter")
        kept = lambda: [json.loads(f.read_text("utf-8"))["libraryItems"] for f in (folder / "home").rglob("library.excalidrawlib")]
        wait_for(lambda: [len(items) for items in kept()] == [1], "item in the library")
        if sys.platform == "darwin":
            [app, *_] = fresh()
            names = system.of_process(app.pid, "get name of menu bar items of menu bar 1")
            assert "Cutboard" in names and "Window" in names, names
            Hands().key("cmd+q")
            wait_for(lambda: app.pid not in {w.pid for w in system.windows()}, "end after Cmd+Q")
    finally:
        for pid in {w.pid for w in fresh()}:
            system.kill(pid)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("program", type=Path)
    parser.add_argument("--shots", type=Path, default=Path("shots"), help="where to keep screenshots, and the events and drawings of a step that failed")
    parser.add_argument("--only", help="part of the name of the steps to run")
    options, failed = parser.parse_args(), []
    options.shots.mkdir(parents=True, exist_ok=True)
    for do in (draws, accessibility, clipboard, word_selection, keeps_work, agents, web_page, looks, file_manager):
        if options.only and options.only not in do.__name__:
            continue
        # The usual folder of a Mac has a name so long that no socket fits in it.
        with tempfile.TemporaryDirectory(prefix="cutboard-e2e-", dir="/tmp" if sys.platform == "darwin" else None, ignore_cleanup_errors=True) as folder:
            apps = []

            def start(*arguments):
                apps.append(App(options.program.resolve(), folder, options.shots, *arguments))
                return apps[-1]

            start.program, start.shots = options.program.resolve(), options.shots
            try:
                do(start, Path(folder).resolve())
                print(f"ok    {do.__name__}", flush=True)
            except Exception:
                failed.append(do.__name__)
                print(f"FAIL  {do.__name__}\n{traceback.format_exc()}", flush=True)
                system.look().save(options.shots / f"failed-{do.__name__}.png")
            for i, app in enumerate(apps):
                said = app.end()
                if own := "".join(line for line in said.splitlines(True) if "SDL EVENT: " not in line):
                    print(own[-2000:], flush=True)
                if do.__name__ in failed:
                    (options.shots / f"failed-{do.__name__}-{i}.log").write_text(said, "utf-8")
            if do.__name__ in failed:
                for i, drawing in enumerate(Path(folder).rglob("*.excalidraw")):
                    shutil.copy(drawing, options.shots / f"failed-{do.__name__}-{i}.excalidraw")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
