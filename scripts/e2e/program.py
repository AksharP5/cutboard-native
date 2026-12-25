"""What the end-to-end tests share: the program as a person uses it, and running steps one by one, each on a desktop of
its own."""

import argparse
import json
import struct
import sys
import time
import traceback
import zlib
from pathlib import Path

from desktop import Desktop

PROGRAM = Path(__file__).resolve().parents[2] / "build/cutboard"
EMPTY_DESKTOP = (63, 63, 63)


def png(width, height, color, notes={}):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    rows = (b"\0" + bytes(color) * width) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + b"".join(chunk(b"tEXt", k.encode() + b"\0" + v) for k, v in notes.items()) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


class Session:
    """The program with one drawing, and what the person does to it."""

    def __init__(self, desktop, program, shots, *arguments):
        self.desktop, self.hands, self.shots = desktop, desktop.hands, shots
        self.program = desktop.start(program, *arguments)
        desktop.wait_for(lambda: self.fills(), "window with a picture that fills it")
        time.sleep(0.3)
        self.hands.move(800, 500)

    def fills(self):
        """Sway shows a picture that is smaller than the window in its middle, and tells the mouse's place on the picture.
        The first one often is, as a window only gets its size once it is on the screen."""
        windows = [w["rect"] for w in self.desktop.windows() if w["pid"] == self.program.pid]
        return windows and self.desktop.pixel(windows[0]["x"] + 3, windows[0]["y"] + 3) != EMPTY_DESKTOP

    def shot(self, name):
        """A picture once the last frame is there, which takes a while on a busy machine without a graphics card."""
        end, before = time.monotonic() + 2, None
        while (now := self.desktop.look()).bytes != before and time.monotonic() < end:
            before = now.bytes
            time.sleep(0.25)
        now.save(self.shots / f"{name}.png")
        return now

    def wait_for_question(self, is_there=True):
        """A question greys the canvas out, which is white in the light theme."""
        self.desktop.wait_for(lambda: (self.desktop.pixel(300, 900) != (255, 255, 255)) == is_there, "question" if is_there else "canvas after the question")
        time.sleep(0.1)

    def quit(self):
        self.desktop.run("swaymsg", "[app_id=.*] kill")
        return self.program.wait(30)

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


def drop(s, kind, *things):
    """Drags things out of another window, which floats at the top left, to the middle of this one."""
    d = s.desktop
    source = d.start(sys.executable, Path(__file__).with_name("drag_source.py"), kind, *things)
    d.wait_for(lambda: any(w["name"] == "source" for w in d.windows()), "window to drag from")
    d.run("swaymsg", "[title=source] floating enable, move position 20 300")
    time.sleep(0.5)
    s.shot("before-drop")
    s.hands.move(100, 400)
    time.sleep(0.03)
    s.hands.button(True)
    for stop in ((300, 450), (900, 500)):
        s.hands.glide(*stop, steps=20)
    # What dropping does is said over the greyed canvas, like a question.
    s.wait_for_question()
    s.shot("dragging")
    s.hands.button(False)
    source.wait(30)


class Steps:
    """`run` does a step, unless `--only` names others, and keeps what failed."""

    def __init__(self, description):
        parser = argparse.ArgumentParser(description=description, formatter_class=argparse.RawDescriptionHelpFormatter)
        parser.add_argument("program", nargs="?", default=PROGRAM, type=Path)
        parser.add_argument("--shots", type=Path, help="where to keep screenshots")
        parser.add_argument("--only", help="part of the name of the steps to run")
        self.options, self.failed = parser.parse_args(), []
        self.program = self.options.program.resolve()

    def run(self, name, do):
        """`do` gets the desktop and `start`, which opens the program there with some arguments."""
        if self.options.only and self.options.only not in name:
            return
        with Desktop() as desktop:
            shots = self.options.shots or desktop.folder
            shots.mkdir(parents=True, exist_ok=True)
            try:
                do(desktop, lambda *arguments: Session(desktop, self.program, shots, *arguments))
                print(f"ok    {name}")
            except Exception:
                self.failed.append(name)
                print(f"FAIL  {name}\n{traceback.format_exc()}")
                desktop.run("grim", shots / f"failed-{name.replace(' ', '-')}.png")
                for each in desktop.programs:
                    print(desktop.output(each)[-2000:])
            sys.stdout.flush()

    def end(self):
        sys.exit(1 if self.failed else 0)
