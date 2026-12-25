"""Draws with a real mouse and keyboard in the real program, saves, opens the file again and compares.

    python3 scripts/e2e/draw.py [PROGRAM] [--shots FOLDER] [--only NAME]

Runs on a private desktop (see desktop.py). Says what each step came to, and fails when any did.
"""

import json
import os
import subprocess
import time
from pathlib import Path

from desktop import RIGHT
from program import Steps, drop, near, png

SHAPES = {"r": "rectangle", "d": "diamond", "o": "ellipse", "a": "arrow", "l": "line"}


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


def drop_picture(s, kind="uris"):
    picture = s.desktop.home / "dropped.png"
    picture.write_bytes(png(120, 90, (47, 158, 68)))
    drop(s, kind, picture)
    [e] = s.save(s.desktop.home / "drop.excalidraw")
    assert e["type"] == "image" and near((e["width"], e["height"]), (120, 90)), e
    assert s.shot("dropped-picture").pixel(900, 500) == (47, 158, 68)


def drop_from_gtk(s):
    drop_picture(s, "files")


def drop_drawing(s):
    path = s.desktop.home / "other one.excalidraw"
    box = {"id": "a", "type": "rectangle", "x": 0, "y": 0, "width": 200, "height": 100, "seed": 3, "version": 1, "versionNonce": 1}
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": [box], "appState": {}, "files": {}}))
    drop(s, "uris", path)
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


def everything(_, start):
    first = start()
    draw_everything(first)
    assert first.quit() == 0
    second = start(first.path)
    second.path = first.path
    assert second.desktop.title().startswith("everything"), second.desktop.title()
    open_again(second, first.read())
    assert second.quit() == 0


def alone(do):
    def run(_, start):
        session = start()
        do(session)
        assert session.program.poll() is None, "it ended"

    return run


if __name__ == "__main__":
    steps = Steps(__doc__)
    steps.run("draw everything", everything)
    steps.run("undo and redo", alone(undo_all))
    steps.run("move with the mouse", alone(move_with_mouse))
    steps.run("copy and paste", alone(copy_and_paste))
    steps.run("paste a picture", alone(paste_picture))
    steps.run("drop a picture", alone(drop_picture))
    steps.run("drop a drawing", alone(drop_drawing))
    if "libSDL3" in subprocess.run(["ldd", steps.program], capture_output=True, text=True).stdout and "LD_LIBRARY_PATH" not in os.environ:
        print("skip  drop from a GTK program: that needs the SDL of a release, see packaging/linux/sdl-file-drop.patch")
    else:
        steps.run("drop from a GTK program", alone(drop_from_gtk))
    steps.run("cursors", alone(cursors))
    steps.run("context menu", alone(context_menu))
    steps.end()
