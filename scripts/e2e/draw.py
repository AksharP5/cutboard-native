"""Draws with a real mouse and keyboard in the real program, saves, opens the file again and compares.

    python3 scripts/e2e/draw.py [PROGRAM] [--shots FOLDER]

Runs on a private desktop (see desktop.py). Says what each step came to, and fails when any did.
"""

import argparse
import json
import os
import struct
import sys
import time
import traceback
import zlib
from pathlib import Path

from desktop import RIGHT, Desktop

PROGRAM = Path(__file__).resolve().parents[2] / "build/cutboard"
SHAPES = {"r": "rectangle", "d": "diamond", "o": "ellipse", "a": "arrow", "l": "line"}


def png(width, height, color):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    rows = (b"\0" + bytes(color) * width) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


class Session:
    """The program with one drawing, and what the person does to it."""

    def __init__(self, desktop, program, shots, *arguments):
        self.desktop, self.hands, self.shots = desktop, desktop.hands, shots
        self.program = desktop.start(program, *arguments)
        desktop.wait_for(desktop.windows, "window")
        time.sleep(0.6)
        self.hands.move(800, 500)

    def shot(self, name):
        path = self.shots / f"{name}.png"
        return self.desktop.shot(path)

    def quit(self):
        self.desktop.run("swaymsg", "[app_id=.*] kill")
        return self.program.wait(10)

    def save(self, path=None):
        """Ctrl+S; the first time a dialog asks for the path. Returns the elements in the file."""
        if path:
            self.path = path
            self.desktop.choose(path)
        before = self.path.stat().st_mtime_ns if self.path.exists() else 0
        self.hands.key("ctrl+s")
        self.desktop.wait_for(lambda: self.path.exists() and self.path.stat().st_mtime_ns != before, f"new {self.path.name}")
        self.desktop.wait_for(lambda: "(unsaved)" not in self.desktop.title(), "saved title")
        return self.read()

    def read(self):
        return [e for e in json.loads(self.path.read_text())["elements"] if not e.get("isDeleted")]


def near(got, want, off=1.5):
    return all(abs(g - w) <= off for g, w in zip(got, want, strict=True))


def draw_everything(s):
    """Every type of element there is a tool for."""
    h, made = s.hands, {}
    for i, (key, kind) in enumerate(SHAPES.items()):
        x = 320 + i * 220
        h.key(key)
        h.drag((x, 200), (x + 120, 300))
        made[kind] = (x, 200, 120, 100)
        h.key("Escape")
    h.key("p")
    h.drag((320, 400), (360, 460), (400, 400), (440, 460))
    h.key("Escape")
    h.key("t")
    h.click(600, 430)
    time.sleep(0.2)
    h.type("Hello, Cutboard")
    h.key("Escape")
    h.key("Escape")
    h.key("f")
    h.drag((900, 380), (1200, 560))
    h.key("Escape")
    picture = s.desktop.home / "picture.png"
    picture.write_bytes(png(80, 60, (224, 49, 49)))
    s.desktop.choose(picture)
    h.move(400, 700)
    h.key("9")
    time.sleep(0.8)
    h.key("Escape")
    s.shot("everything")
    elements = s.save(s.desktop.home / "everything.excalidraw")
    kinds = sorted(e["type"] for e in elements)
    assert kinds == sorted([*SHAPES.values(), "freedraw", "text", "frame", "image"]), kinds
    first = next(e for e in elements if e["type"] == "rectangle")
    dx, dy = first["x"] - 320, first["y"] - 200
    for e in elements:
        if e["type"] in ("rectangle", "diamond", "ellipse"):
            want = made[e["type"]]
            assert near((e["x"] - dx, e["y"] - dy, e["width"], e["height"]), want), (e["type"], e["x"], e["y"], want)
        if e["type"] == "text":
            assert e["text"] == "Hello, Cutboard", e["text"]
        if e["type"] == "freedraw":
            assert len(e["points"]) > 10 and near((e["width"], e["height"]), (120, 60), 3), (len(e["points"]), e["width"], e["height"])


def open_again(s, before):
    """What a second start reads and writes is what the first one wrote."""
    after = s.read()
    s.hands.key("r")
    s.hands.drag((320, 800), (420, 880))
    s.hands.key("Escape")
    s.save()
    s.hands.key("ctrl+z")
    after = s.save()
    changed = [(a["type"], k, a[k], b.get(k)) for a, b in zip(before, after, strict=True) for k in a if a[k] != b.get(k)]
    assert not changed, changed[:5]
    s.shot("opened-again")


def undo_all(s):
    h = s.hands
    for _ in range(3):
        h.key("r")
        h.drag((400, 300), (500, 400))
    elements = s.save(s.desktop.home / "undo.excalidraw")
    assert len(elements) == 3, len(elements)
    for _ in range(3):
        h.key("ctrl+z")
    assert len(s.save()) == 0
    for _ in range(3):
        h.key("ctrl+shift+z")
    assert len(s.save()) == 3


def move_with_mouse(s):
    h = s.hands
    h.key("r")
    h.drag((400, 300), (600, 400))
    x, y = (lambda e: (e["x"], e["y"]))(s.save(s.desktop.home / "move.excalidraw")[0])
    h.drag((500, 300), (640, 370))
    [e] = s.save()
    assert near((e["x"] - x, e["y"] - y), (140, 70)), (e["x"] - x, e["y"] - y)


def copy_and_paste(s):
    h = s.hands
    h.key("r")
    h.drag((400, 300), (500, 400))
    h.key("ctrl+c")
    kinds = s.desktop.run("wl-paste", "-l").stdout
    assert "text/plain" in kinds, kinds
    h.move(900, 600)
    h.key("ctrl+v")
    elements = s.save(s.desktop.home / "paste.excalidraw")
    assert len(elements) == 2 and elements[0]["id"] != elements[1]["id"], elements
    h.key("shift+alt+c")
    s.desktop.wait_for(lambda: "image/png" in s.desktop.run("wl-paste", "-l").stdout, "picture on the clipboard")


def paste_picture(s):
    picture = s.desktop.home / "copied.png"
    picture.write_bytes(png(120, 90, (25, 113, 194)))
    with picture.open("rb") as file:
        s.desktop.start("wl-copy", "-t", "image/png", stdin=file).wait(5)
    s.hands.move(700, 500)
    s.hands.key("ctrl+v")
    time.sleep(0.8)
    [e] = s.save(s.desktop.home / "picture.excalidraw")
    assert e["type"] == "image" and near((e["width"], e["height"]), (120, 90)), e
    assert s.shot("pasted-picture").pixel(700, 500) == (25, 113, 194)


def drop(s, kind, *things):
    """Drags things out of another window, which floats at the top left, to the middle of this one."""
    d = s.desktop
    source = d.start(sys.executable, Path(__file__).with_name("drag_source.py"), kind, *things)
    d.wait_for(lambda: any(w["name"] == "source" for w in d.windows()), "window to drag from")
    d.run("swaymsg", "[title=source] floating enable, move position 20 300")
    time.sleep(0.5)
    s.shot("before-drop")
    s.hands.drag((100, 400), (300, 450), (900, 500), steps=20)
    time.sleep(0.8)
    source.terminate()
    source.wait(5)


def drop_picture(s):
    picture = s.desktop.home / "dropped.png"
    picture.write_bytes(png(120, 90, (47, 158, 68)))
    drop(s, "files", picture)
    [e] = s.save(s.desktop.home / "drop.excalidraw")
    assert e["type"] == "image" and near((e["width"], e["height"]), (120, 90)), e
    assert s.shot("dropped-picture").pixel(900, 500) == (47, 158, 68)


def drop_drawing(s):
    path = s.desktop.home / "other one.excalidraw"
    box = {"id": "a", "type": "rectangle", "x": 0, "y": 0, "width": 200, "height": 100, "seed": 3, "version": 1, "versionNonce": 1}
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": [box], "appState": {}, "files": {}}))
    drop(s, "files", path)
    s.desktop.wait_for(lambda: s.desktop.title().startswith("other one"), "title of the dropped drawing")


def cursors(s):
    """Looks at the mouse cursors that are pictures of ours; `grim -c` has them in the screenshot."""
    s.hands.move(700, 500)
    for key, name in (("e", "eraser"), ("k", "laser"), ("h", "hand"), ("r", "cross")):
        s.hands.key(key)
        s.hands.move(701, 500)
        time.sleep(0.2)
        s.desktop.run("grim", "-c", "-g", "660,460 80x80", s.shots / f"cursor-{name}.png")


def context_menu(s):
    h = s.hands
    h.key("r")
    h.drag((400, 300), (600, 450))
    h.click(500, 300, RIGHT)
    time.sleep(0.3)
    s.shot("context-menu")
    h.key("Escape")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("program", nargs="?", default=PROGRAM, type=Path)
    parser.add_argument("--shots", type=Path, help="where to keep screenshots")
    parser.add_argument("--only", help="part of the name of the steps to run")
    options = parser.parse_args()
    program, failed = options.program.resolve(), []

    def step(name, do):
        if options.only and options.only not in name:
            return
        with Desktop() as desktop:
            shots = options.shots or desktop.folder
            shots.mkdir(parents=True, exist_ok=True)
            try:
                do(desktop, shots)
                print(f"ok    {name}")
            except Exception:
                failed.append(name)
                print(f"FAIL  {name}\n{traceback.format_exc()}")
                desktop.run("grim", shots / f"failed-{name.replace(' ', '-')}.png")
                for each in desktop.programs:
                    print(desktop.output(each)[-2000:])
            sys.stdout.flush()

    def alone(do):
        def run(desktop, shots):
            session = Session(desktop, program, shots)
            do(session)
            assert session.program.poll() is None, "it ended"

        return run

    def everything(desktop, shots):
        first = Session(desktop, program, shots)
        draw_everything(first)
        assert first.quit() == 0
        path = first.path
        second = Session(desktop, program, shots, path)
        second.path = path
        assert desktop.title().startswith("everything"), desktop.title()
        open_again(second, first.read())
        assert second.quit() == 0

    step("draw everything", everything)
    step("undo and redo", alone(undo_all))
    step("move with the mouse", alone(move_with_mouse))
    step("copy and paste", alone(copy_and_paste))
    step("paste a picture", alone(paste_picture))
    step("drop a picture", alone(drop_picture))
    step("drop a drawing", alone(drop_drawing))
    step("cursors", alone(cursors))
    step("context menu", alone(context_menu))
    return 1 if failed else 0


if __name__ == "__main__":
    os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    sys.exit(main())
