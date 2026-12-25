"""Uses Cutboard on a real Windows or macOS desktop as a person does: mouse, keyboard, clipboard, dialogs, other programs.

    python scripts/e2e/systems.py PROGRAM [--shots FOLDER] [--only NAME]

It takes over the mouse, the keyboard and the clipboard of the desktop it runs on, so only run it on a computer that nobody is
using, such as a CI runner. Drawings and settings go to a temporary folder. `draw.py` and `documents.py` do the same on Linux.
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8", errors="replace")
if sys.platform == "win32":
    import windows as system
else:
    import macos as system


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

    def __init__(self, program, folder, shots, *arguments, home=True, at=(20, 20, 1200, 700)):
        self.path, self.folder, self.shots, self.hands = Path(program), Path(folder), Path(shots), Hands()
        self.env = os.environ | ({"CUTBOARD_HOME": str(self.folder / "home")} if home else {})
        self.log = open(self.folder / f"program-{time.monotonic_ns()}.log", "w+")
        self.program = subprocess.Popen([str(self.path), *map(str, arguments)], env=self.env, cwd=self.folder, stdout=self.log, stderr=self.log)
        wait_for(self.window, "window", 10)
        if at:
            system.place(self.window(), *at)
        time.sleep(1.5)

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
            system.answer_dialog(self.hands, path)
            self.file = Path(path)
        wait_for(self.file.exists, self.file.name)
        time.sleep(0.5)
        return [e for e in json.loads(self.file.read_text("utf-8"))["elements"] if not e.get("isDeleted")]

    def end(self):
        if self.program.poll() is None:
            system.kill(self.program)
        self.program.wait(10)
        self.log.flush()
        return Path(self.log.name).read_text("utf-8", "replace")
