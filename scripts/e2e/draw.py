"""Draws with a real mouse and keyboard in the real program, saves, opens the file again and compares.

    python3 scripts/e2e/draw.py [PROGRAM] [--shots FOLDER] [--only NAME]

Runs on a private desktop (see desktop.py). Says what each step came to, and fails when any did.
"""

import http.server
import json
import os
import signal
import subprocess
import threading
import time
from pathlib import Path
from xml.etree import ElementTree

from desktop import MIDDLE, RIGHT, InputMethod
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
    s.desktop.wait_for(lambda: s.desktop.pixel(800, 500) == (224, 49, 49), "picture")
    time.sleep(0.3)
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
    """What a second start reads and writes is what the first one wrote. Opening turns no `boundElements` into an empty list, as upstream does."""
    after = s.read()
    s.hands.key("r")
    s.hands.drag((320, 800), (420, 880))
    s.save()
    s.hands.key("ctrl+z")
    after = s.save()
    changed = [(a["type"], k, a[k], b.get(k)) for a, b in zip(before, after, strict=True) for k in a if a[k] != b.get(k) and (k, a[k], b.get(k)) != ("boundElements", None, [])]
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
    s.desktop.wait_for(lambda: "text/plain" in s.desktop.run("wl-paste", "-l").stdout, "drawing on the clipboard")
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
    s.desktop.wait_for(lambda: s.desktop.pixel(680, 480) == (25, 113, 194), "picture on the canvas")
    [e] = s.save(s.desktop.home / "picture.excalidraw")
    assert e["type"] == "image" and near((e["width"], e["height"]), (120, 90)), e
    s.shot("pasted-picture")


def drop_picture(s, kind="uris"):
    picture = s.desktop.home / "dropped.png"
    picture.write_bytes(png(120, 90, (47, 158, 68)))
    drop(s, kind, picture)
    s.desktop.wait_for(lambda: s.desktop.pixel(870, 480) == (47, 158, 68), "picture on the canvas")
    [e] = s.save(s.desktop.home / "drop.excalidraw")
    assert e["type"] == "image" and near((e["width"], e["height"]), (120, 90)), e
    s.shot("dropped-picture")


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
    h, d = s.hands, s.desktop
    look = lambda: d.run("grim", "-c", "-t", "ppm", "-g", "660,460 80x80", s.shots / "cursor.ppm") and (s.shots / "cursor.ppm").read_bytes()
    h.move(700, 500)
    before = look()
    for key, name in (("e", "eraser"), ("k", "laser"), ("h", "hand"), ("r", "cross"), ("i", "eye-dropper")):
        h.key(key)
        h.move(701, 500)
        d.wait_for(lambda: look() != before, f"new cursor for {name}")
        time.sleep(0.3)
        before = look()
        d.run("grim", "-c", "-g", "660,460 80x80", s.shots / f"cursor-{name}.png")
    (s.shots / "cursor.ppm").unlink()


def context_menu(s):
    h = s.hands
    h.key("r")
    h.drag((400, 300), (600, 450))
    h.click(500, 300, RIGHT)
    time.sleep(0.3)
    s.shot("context-menu")
    h.key("Escape")


def resize(s):
    """The canvas fills a window whose size changes, and the drawing stays where it was."""
    s.hands.key("r")
    s.hands.drag((400, 300), (500, 400))
    s.hands.key("Escape")
    s.desktop.run("swaymsg", "[title=Cutboard] floating enable, resize set 1000 700, move position 0 0")
    time.sleep(0.6)
    small = s.shot("resized")
    assert small.ink(395, 295, 110, 10) > 80, "the rectangle moved"
    assert small.pixel(980, 500) == (255, 255, 255), small.pixel(980, 500)
    s.desktop.run("swaymsg", "[title=Cutboard] floating disable")
    time.sleep(0.6)
    assert s.shot("resized-back").pixel(1580, 500) == (255, 255, 255)


def export(s):
    """The dialog shows the drawing, and its button writes a picture that has the drawing in it."""
    s.hands.key("r")
    s.hands.drag((400, 300), (700, 500))
    s.hands.key("Escape")
    s.hands.key("ctrl+shift+e")
    white = (255, 255, 255)
    s.desktop.wait_for(lambda: s.desktop.pixel(300, 300) != white and s.desktop.pixel(620, 480) == white, "picture of the drawing in the dialog")
    time.sleep(0.5)
    assert s.shot("export-dialog").ink(462, 380, 316, 216) > 300, "the picture is empty"
    picture = s.desktop.home / "out.png"
    s.desktop.choose(picture)
    s.hands.click(1105, 811)
    s.desktop.wait_for(lambda: picture.exists() and picture.stat().st_size, "exported picture")
    time.sleep(0.5)
    s.shot("exported")
    assert picture.read_bytes().startswith(b"\x89PNG")
    s.hands.click(1239, 223)
    s.desktop.choose(picture.with_suffix(".svg"))
    time.sleep(0.5)
    s.hands.click(1105, 811)
    picture = picture.with_suffix(".svg")
    s.desktop.wait_for(lambda: picture.exists() and picture.stat().st_size, "exported SVG")
    svg = ElementTree.parse(picture).getroot()
    assert (svg.get("width"), svg.get("height")) == ("320", "220") and svg.findall(".//{*}path"), svg.attrib


def sharp_after_zoom(s):
    """While the wheel zooms, the last picture is stretched. Soon after, everything is drawn anew."""
    s.hands.key("o")
    s.hands.drag((700, 400), (900, 600))
    s.hands.key("Escape")
    s.hands.move(800, 500)
    s.hands.hold("ctrl")
    s.hands.press("ctrl")
    for _ in range(4):
        s.hands.scroll(notches=-1)
        time.sleep(0.03)
    s.hands.release("ctrl")
    s.hands.hold()
    time.sleep(1.2)
    zoomed = s.shot("zoomed")
    s.desktop.run("swaymsg", "[title=Cutboard] floating enable, resize set 1500 900, move position 0 0")
    time.sleep(0.4)
    s.desktop.run("swaymsg", "[title=Cutboard] floating disable")
    time.sleep(0.8)
    anew = s.shot("zoomed-anew")
    assert zoomed.ink(400, 100, 800, 800) > 1000, "nothing there"
    different = sum(zoomed.pixel(x, y) != anew.pixel(x, y) for y in range(100, 900) for x in range(300, 1300))
    assert different == 0, f"{different} pixels"


def pictures_of_a_page(s):
    """Pasting a part of a web page fetches its pictures, but never from this computer or the home network: a page could
    otherwise have Cutboard ask the router or a local program for something."""
    asked = []

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            self.send_error(404)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as site:
        threading.Thread(target=site.serve_forever, daemon=True).start()
        html = s.desktop.home / "part.html"
        html.write_text(f'<p>words</p><img src="http://127.0.0.1:{site.server_port}/a.png">')
        with html.open("rb") as file:
            s.desktop.start("wl-copy", "-t", "text/html", stdin=file).wait(5)
        s.hands.key("ctrl+v")
        s.wait_for_question()
        site.shutdown()
    s.shot("picture-not-fetched")
    assert not asked, asked


def flowchart(s):
    """The nodes that Ctrl and an arrow key will add show before the key is released."""
    s.hands.key("r")
    s.hands.drag((400, 400), (550, 480))
    h = s.hands
    h.press("ctrl")
    h.key("ArrowRight")
    s.desktop.wait_for(lambda: s.desktop.look().ink(640, 380, 300, 130) > 100, "node beside the first")
    s.shot("flowchart")
    h.release("ctrl")
    assert len(s.save(s.desktop.home / "flow.excalidraw")) == 3


def typing(s):
    """Lines, the caret by keys and mouse, a selection, the clipboard, and undo of all that was typed."""
    h, d = s.hands, s.desktop
    part = ("-g", "580,400 400x200")
    h.key("t")
    h.click(600, 430)
    time.sleep(0.2)
    h.type("Hello\nwrld")
    h.move(1000, 800)
    seen = d.look(*part).bytes
    d.wait_for(lambda: d.look(*part).bytes != seen, "blinking caret", 3)
    for _ in range(3):
        h.key("ArrowLeft")
    h.type("o")
    plain = d.look(*part).ink(0, 0, 400, 200)
    h.key("ctrl+a")
    d.wait_for(lambda: d.look(*part).ink(0, 0, 400, 200) > plain + 500, "selection")
    s.shot("typing-selected")
    h.key("ctrl+c")
    h.key("ArrowRight")
    h.type("\n")
    h.key("ctrl+v")
    h.click(601, 432)
    h.type("> ")
    s.shot("typing")
    h.key("Escape")
    [text] = s.save(d.home / "typing.excalidraw")
    assert text["text"] == "> Hello\nworld\nHello\nworld", text["text"]
    h.key("ctrl+z")
    assert s.save() == []
    h.key("ctrl+shift+z")
    h.click(640, 440, times=2)
    h.key("End")
    h.type("!")
    h.key("Escape")
    assert s.save()[0]["text"].startswith("> Hello!\n"), s.read()[0]["text"]


def typing_at_once(s):
    """What is typed before the window has shown the caret is not lost."""
    h, program = s.hands, s.program
    h.key("t")
    time.sleep(0.3)
    program.send_signal(signal.SIGSTOP)
    h.click(600, 430)
    h.type("Fast")
    program.send_signal(signal.SIGCONT)
    time.sleep(0.5)
    h.type("er")
    h.key("Escape")
    [text] = s.save(s.desktop.home / "fast.excalidraw")
    assert text["text"] == "Faster", text["text"]


def selecting_text(s):
    """The mouse and the keys select in the text being edited, and undo there takes back what was typed."""
    h, d = s.hands, s.desktop
    h.key("t")
    h.click(600, 430)
    time.sleep(0.2)
    h.type("one two")
    # Sooner it would be the third press, which selects the line.
    time.sleep(0.6)
    h.click(620, 430, times=2)
    s.shot("selected-word")
    h.type("1")
    h.key("End")
    h.key("shift+ctrl+ArrowLeft")
    h.type("2")
    h.drag((601, 430), (720, 430))
    s.shot("selected-by-mouse")
    h.type("all")
    h.key("ctrl+z")
    s.shot("undone-while-typing")
    h.key("Escape")
    [text] = s.save(d.home / "selecting.excalidraw")
    assert text["text"] == "1 2", text["text"]


def primary_selection(s):
    """What is selected can be pasted elsewhere with the wheel button, which pastes here too unless it moves the canvas."""
    h, d = s.hands, s.desktop
    primary = lambda: d.run("wl-paste", "-n", "-p").stdout
    h.key("t")
    h.click(600, 430)
    time.sleep(0.2)
    h.type("one two")
    h.key("shift+ctrl+ArrowLeft")
    d.wait_for(lambda: primary() == "two", "the selected word in the primary selection")
    h.key("Escape")
    h.key("Escape")
    d.start("wl-copy", "-p", "from elsewhere")
    d.wait_for(lambda: primary() == "from elsewhere", "another program's primary selection")
    h.drag((900, 700), (960, 700), button=MIDDLE)
    h.click(900, 600, MIDDLE)
    d.wait_for(lambda: d.look().ink(820, 585, 160, 30) > 0, "pasted text")
    s.shot("primary-selection")
    texts = s.save(d.home / "primary.excalidraw")
    assert [e["text"] for e in texts] == ["one two", "from elsewhere"], texts


def menu_of_a_text(s):
    """A right click on the text being edited opens its own menu, which works on the selection there."""
    h, d = s.hands, s.desktop
    h.key("t")
    h.click(600, 430)
    time.sleep(0.2)
    h.type("one two")
    time.sleep(0.6)
    h.click(620, 430, times=2)
    h.click(615, 432, button=RIGHT)
    time.sleep(0.3)
    s.shot("text-menu")
    h.key("Escape")
    h.click(615, 432, button=RIGHT)
    time.sleep(0.3)
    h.click(660, 526)  # Cut
    time.sleep(0.3)
    s.shot("text-cut")
    h.click(615, 432, button=RIGHT)
    time.sleep(0.3)
    h.click(660, 455)  # Undo
    time.sleep(0.3)
    s.shot("text-undo")
    h.click(615, 432, button=RIGHT)
    time.sleep(0.3)
    h.click(660, 484)  # Redo
    time.sleep(0.3)
    h.key("End")
    h.click(644, 432, button=RIGHT)
    time.sleep(0.3)
    s.shot("text-menu-without-selection")
    h.click(690, 585)  # Paste
    time.sleep(0.3)
    h.key("Escape")
    [text] = s.save(d.home / "menu.excalidraw")
    assert text["text"] == " twoone", text["text"]


def labels(s):
    """Text in a shape and on an arrow belongs to it, wraps in it and moves with it."""
    h, d = s.hands, s.desktop
    h.key("r")
    h.drag((400, 300), (560, 420))
    h.key("Enter")
    time.sleep(0.2)
    h.type("A label that wraps")
    s.shot("label-typing")
    h.key("Escape")
    h.key("Escape")
    h.key("a")
    h.drag((700, 300), (1000, 300))
    h.key("Escape")
    h.click(850, 300, times=2)
    time.sleep(0.2)
    h.type("yes")
    h.key("Escape")
    h.key("Escape")
    h.drag((400, 360), (400, 560))
    s.shot("labels")
    by_type = lambda kind: [e for e in made if e["type"] == kind]
    made = s.save(d.home / "labels.excalidraw")
    [box], [arrow], texts = by_type("rectangle"), by_type("arrow"), by_type("text")
    inside, on = (next(t for t in texts if t["containerId"] == e["id"]) for e in (box, arrow))
    assert inside["originalText"] == "A label that wraps" and "\n" in inside["text"], inside["text"]
    assert near((inside["x"] + inside["width"] / 2, inside["y"] + inside["height"] / 2), (box["x"] + 80, box["y"] + box["height"] / 2)), inside
    assert on["text"] == "yes" and near((on["x"] + on["width"] / 2, on["y"] + on["height"] / 2), (arrow["x"] + 150, arrow["y"])), on


def input_method(s):
    """What an input method composes shows at the caret, and only becomes text once it is given."""
    h, d = s.hands, s.desktop
    writer = InputMethod(d.display)
    assert not writer.is_wanted()
    h.key("t")
    h.click(600, 430)
    d.wait_for(writer.is_wanted, "caret that the input method hears of")
    h.type("a ")
    writer.write(composing="にほ")
    d.wait_for(lambda: d.look().ink(620, 400, 100, 60) > 100, "text being composed")
    s.shot("composing")
    writer.write(composing="日本")
    writer.write(text="日本語")
    s.shot("composed")
    h.key("Escape")
    d.wait_for(lambda: not writer.is_wanted(), "end of typing")
    [text] = s.save(d.home / "composed.excalidraw")
    assert text["text"] == "a 日本語", text["text"]


def first_text_of_a_script(d, start):
    """Text is as wide as its font the first time too: pasted into one program and typed into the other, neither of which had
    a font for it yet."""
    words = ["ไทยไทยไทย", "ខ្មែរ", "አማርኛ"]
    writer, kept = InputMethod(d.display), []
    for i, word in enumerate(words):
        d.env["HOME"], d.env["XDG_DATA_HOME"], d.env["XDG_CACHE_HOME"] = (str(d.home / f"{i}{part}") for part in ("", "/data", "/cache"))
        typed = start()
        typed.hands.key("t")
        typed.hands.click(600, 430)
        d.wait_for(writer.is_wanted, "caret that the input method hears of")
        writer.write(text=word)
        typed.hands.key("ctrl+a")
        typed.hands.key("ctrl+c")
        typed.hands.key("Escape")
        [first] = typed.save(d.home / f"typed{i}.excalidraw")
        d.env["HOME"], d.env["XDG_DATA_HOME"], d.env["XDG_CACHE_HOME"] = (str(d.home / f"{i}b{part}") for part in ("", "/data", "/cache"))
        pasted = start()
        pasted.hands.key("ctrl+v")
        time.sleep(1)
        pasted.hands.move(800, 700)
        pasted.hands.key("ctrl+v")
        time.sleep(0.5)
        pasted.shot(f"first-text-{i}")
        both = pasted.save(d.home / f"pasted{i}.excalidraw")
        assert [e["text"] for e in both] == [word, word], [e["text"] for e in both]
        kept.append((word, first["width"], *(e["width"] for e in both)))
        assert pasted.program.terminate() is None and typed.program.terminate() is None
        pasted.program.wait(10), typed.program.wait(10)
    print("      " + ", ".join(f"{word} {typed:.3f}" for word, typed, *_ in kept))
    assert all(max(widths) - min(widths) < 0.001 for _, *widths in kept), kept


def web_page(d, start):
    """An embedded page is live: a click in its middle activates it, and the next ones and the keys are its own."""
    page = "<body style='margin:0;background:#d3f9d8'><input id=i autofocus style='position:absolute;left:20px;top:20px;width:200px' oninput=\"document.body.style.background='#ffd43b'\">"
    embed = {"id": "page", "type": "iframe", "x": 0, "y": 0, "width": 600, "height": 400, "seed": 3, "version": 1, "versionNonce": 1, "roughness": 0, "strokeColor": "transparent",
             "customData": {"generationData": {"status": "done", "html": page}}}
    path = d.home / "page.excalidraw"
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": [embed], "appState": {}, "files": {}}))
    s = start(path)
    green, yellow = (211, 249, 216), (255, 212, 59)
    d.wait_for(lambda: d.pixel(1000, 600) == green, "the page", 60)
    s.shot("web-page")
    s.hands.move(801, 500)
    d.wait_for(lambda: d.pixel(720, 500) != green, "what a click does")
    s.hands.click(800, 500)
    d.wait_for(lambda: d.pixel(720, 500) == green, "the page without that")
    time.sleep(0.3)
    s.hands.click(620, 332)
    d.wait_for(lambda: d.pixel(600, 321) not in (green, (255, 255, 255)), "the ring of the field with the keyboard")
    s.hands.type("abc")
    d.wait_for(lambda: d.pixel(1000, 600) == yellow, "what typing in the page does")
    s.shot("web-page-typed")
    s.hands.key("Escape")
    s.hands.key("ctrl+a")
    s.shot("web-page-buttons")
    s.hands.click(1131, 363)
    d.wait_for(lambda: d.pixel(100, 950) == yellow and d.pixel(200, 30) == (255, 255, 255) and d.pixel(400, 77) == yellow, "the page in full screen, as large as in a browser")
    s.shot("web-page-full-screen")
    s.hands.key("Escape")
    d.wait_for(lambda: d.pixel(100, 950) != yellow, "the canvas after full screen")
    s.shot("web-page-after-full-screen")
    s.hands.click(300, 800)
    assert [e["id"] for e in json.loads(path.read_text())["elements"]] == ["page"]
    assert s.quit() == 0


def dialogs(d, start):
    """Finds text, makes a chart of pasted cells, and draws a Mermaid diagram, whose definition is there the next time."""
    s = start()
    h = s.hands
    h.key("t")
    h.click(600, 300)
    h.type("needle in a haystack")
    h.key("Escape")
    h.key("Escape")
    h.key("ctrl+f")
    d.wait_for(lambda: d.pixel(1450, 100) != (255, 255, 255), "search")
    h.type("needle")
    d.wait_for(lambda: d.pixel(604, 291) != (255, 255, 255), "mark on what was found")
    s.shot("search")
    h.key("Escape")
    d.wait_for(lambda: d.pixel(1450, 100) == (255, 255, 255), "canvas after the search")
    h.click(800, 700)
    cells = d.home / "cells.txt"
    cells.write_text("Month\tSales\nJan\t10\nFeb\t25\nMar\t17\n")
    with cells.open("rb") as file:
        d.start("wl-copy", "-t", "text/plain", stdin=file).wait(5)
    h.key("ctrl+v")
    s.wait_for_question()
    s.shot("paste-chart")
    h.click(660, 430)
    s.wait_for_question(False)
    elements = s.save(d.home / "dialogs.excalidraw")
    assert "Feb" in [e.get("text") for e in elements], elements
    h.key("ctrl+/")
    s.wait_for_question()
    h.type("mermaid")
    time.sleep(0.5)
    h.key("Enter")
    d.wait_for(lambda: d.pixel(300, 900) == (255, 255, 255), "Mermaid dialog")
    h.key("ctrl+a")
    h.type("flowchart LR\nOne-->Two\nThree-->Four")
    h.key("alt+ArrowUp")
    h.key("ctrl+shift+k")
    d.wait_for(lambda: d.look().ink(1050, 475, 90, 70), "preview")
    s.shot("mermaid")
    h.key("ctrl+Enter")
    d.wait_for(lambda: d.pixel(20, 200) == (255, 255, 255), "canvas with the diagram")
    added = s.save()[len(elements):]
    assert {"One", "Two"} <= {e.get("text") for e in added} and "arrow" in [e["type"] for e in added], added
    s.shot("diagram")
    assert s.quit() == 0
    assert json.loads((d.home / "config/cutboard/settings.json").read_text())["mermaid"] == "flowchart LR\nOne-->Two"
    s = start()
    s.hands.key("ctrl+/")
    s.wait_for_question()
    s.hands.type("mermaid")
    time.sleep(0.5)
    s.hands.key("Enter")
    d.wait_for(lambda: d.pixel(300, 900) == (255, 255, 255), "Mermaid dialog")
    d.wait_for(lambda: d.look().ink(1050, 475, 90, 70), "preview of the last definition")
    s.shot("mermaid-again")


def everything(_, start):
    first = start()
    draw_everything(first)
    assert first.quit() == 0
    second = start(first.path)
    second.path = first.path
    assert second.desktop.title().startswith("everything"), second.desktop.title()
    open_again(second, first.read())
    assert second.quit() == 0


def open_large_drawing(d, start):
    """Too large for the window, it opens on what is closest to the middle of an empty canvas. In a window of this size
    upstream scrolls to 40, 20: the near one is in the middle, and the right edge of its neighbour at 970."""
    boxes = {"near": (710, 430), "neighbour": (830, 510), "far": (-3000, -900)}
    path = d.home / "large.excalidraw"
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "elements": [{"id": name, "type": "rectangle", "x": x, "y": y, "width": 100, "height": 100} for name, (x, y) in boxes.items()], "appState": {}}))
    s = start(path)
    look = s.shot("large-drawing")
    assert look.ink(745, 470, 10, 40) and look.ink(965, 560, 10, 40), "it opened somewhere else"
    assert s.quit() == 0


def alone(do):
    def run(_, start):
        session = start()
        do(session)
        assert session.program.poll() is None, "it ended"

    return run


if __name__ == "__main__":
    steps = Steps(__doc__)
    steps.run("draw everything", everything)
    steps.run("open a large drawing", open_large_drawing)
    steps.run("typing", alone(typing))
    steps.run("typing at once", alone(typing_at_once))
    steps.run("selecting text", alone(selecting_text))
    steps.run("primary selection", alone(primary_selection))
    steps.run("menu of a text", alone(menu_of_a_text))
    steps.run("labels", alone(labels))
    steps.run("input method", alone(input_method))
    steps.run("first text of a script", first_text_of_a_script)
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
    steps.run("resize", alone(resize))
    steps.run("export", alone(export))
    steps.run("dialogs", dialogs)
    steps.run("sharp after zooming", alone(sharp_after_zoom))
    steps.run("pictures of a page", alone(pictures_of_a_page))
    steps.run("flowchart", alone(flowchart))
    steps.run("web page", web_page)
    steps.run("context menu", alone(context_menu))
    steps.end()
