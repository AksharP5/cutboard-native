"""A private Wayland desktop with a virtual mouse and keyboard, for driving the real program.

Starts sway without a screen, in a folder of its own, so nothing here can reach the desktop of whoever runs it.
Needs sway, grim and xkbcli. Speaks the Wayland wire protocol itself, as few systems have tools for a virtual mouse.
"""

import array
import contextlib
import os
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

LEFT, RIGHT, MIDDLE = 0x110, 0x111, 0x112

KEYS = {
    "Escape": 1, "Backspace": 14, "Tab": 15, "Enter": 28, "ctrl": 29, "shift": 42, "alt": 56, "Space": 57, "super": 125,
    "ArrowUp": 103, "ArrowLeft": 105, "ArrowRight": 106, "ArrowDown": 108, "Delete": 111, "Home": 102, "End": 107,
    "F1": 59, "F2": 60, "F11": 87, "-": 12, "=": 13, "[": 26, "]": 27, ";": 39, "'": 40, ",": 51, ".": 52, "/": 53, "\\": 43, "`": 41,
}
KEYS.update({c: 2 + i for i, c in enumerate("1234567890")})
for row, first in (("qwertyuiop", 16), ("asdfghjkl", 30), ("zxcvbnm", 44)):
    KEYS.update({c: first + i for i, c in enumerate(row)})
SHIFTED = dict(zip('!@#$%^&*()_+{}:"<>?|~', "1234567890-=[];',./\\`"))
MODIFIERS = {"shift": 1, "ctrl": 4, "alt": 8, "super": 64}


class Wire:
    """Just enough of a Wayland client to bind globals and send requests."""

    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(str(path))
        self.next_id = 2
        self.globals = {}
        self.inbox = b""
        self.registry = self.new_id()
        self.send(1, 1, struct.pack("<I", self.registry))
        self.sync()

    def new_id(self):
        self.next_id += 1
        return self.next_id - 1

    def send(self, target, opcode, body=b"", fds=()):
        ancillary = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", fds))] if fds else []
        self.sock.sendmsg([struct.pack("<II", target, (len(body) + 8) << 16 | opcode) + body], ancillary)

    def sync(self):
        """Waits until everything sent so far has been handled."""
        done = self.new_id()
        self.send(1, 0, struct.pack("<I", done))
        while True:
            while len(self.inbox) >= 8:
                target, head = struct.unpack_from("<II", self.inbox)
                size, opcode = head >> 16, head & 0xFFFF
                if len(self.inbox) < size:
                    break
                body, self.inbox = self.inbox[8:size], self.inbox[size:]
                if target == done:
                    return
                if target == 1 and opcode == 0:
                    raise RuntimeError(f"wayland error: {body!r}")
                if target == self.registry and opcode == 0:
                    name, length = struct.unpack_from("<II", body)
                    self.globals[body[8 : 8 + length - 1].decode()] = name
            data = self.sock.recv(65536)
            if not data:
                raise RuntimeError("the compositor closed the connection")
            self.inbox += data

    def bind(self, interface, version=1):
        name = self.globals[interface]
        new = self.new_id()
        text = interface.encode() + b"\0"
        self.send(self.registry, 0, struct.pack("<II", name, len(text)) + text + b"\0" * (-len(text) % 4) + struct.pack("<II", version, new))
        return new


class Hands:
    """The mouse and the keyboard. Positions are in pixels of the desktop's layout."""

    def __init__(self, display, width, height):
        self.wire = Wire(display)
        self.size = (width, height)
        self.at = (0.0, 0.0)
        seat = self.wire.bind("wl_seat")
        mice = self.wire.bind("zwlr_virtual_pointer_manager_v1")
        boards = self.wire.bind("zwp_virtual_keyboard_manager_v1")
        self.mouse = self.wire.new_id()
        self.wire.send(mice, 0, struct.pack("<II", seat, self.mouse))
        self.board = self.wire.new_id()
        self.wire.send(boards, 0, struct.pack("<II", seat, self.board))
        keymap = subprocess.run(["xkbcli", "compile-keymap", "--layout", "us"], capture_output=True, check=True).stdout + b"\0"
        fd = os.memfd_create("keymap")
        os.write(fd, keymap)
        self.wire.send(self.board, 0, struct.pack("<II", 1, len(keymap)), [fd])
        os.close(fd)
        self.wire.sync()

    def now(self):
        return int(time.monotonic() * 1000) & 0xFFFFFFFF

    def move(self, x, y):
        self.at = (x, y)
        w, h = self.size
        self.wire.send(self.mouse, 1, struct.pack("<IIIII", self.now(), round(x * 100), round(y * 100), w * 100, h * 100))
        self.wire.send(self.mouse, 4)

    def button(self, down, button=LEFT):
        self.wire.send(self.mouse, 2, struct.pack("<III", self.now(), button, int(down)))
        self.wire.send(self.mouse, 4)

    def glide(self, x, y, steps=10, pause=0.008):
        x0, y0 = self.at
        for i in range(1, steps + 1):
            self.move(x0 + (x - x0) * i / steps, y0 + (y - y0) * i / steps)
            time.sleep(pause)

    def drag(self, start, *stops, button=LEFT, steps=10):
        self.move(*start)
        time.sleep(0.03)
        self.button(True, button)
        time.sleep(0.03)
        for stop in stops:
            self.glide(*stop, steps=steps)
        time.sleep(0.03)
        self.button(False, button)
        time.sleep(0.05)

    def click(self, x, y, button=LEFT, times=1):
        self.move(x, y)
        time.sleep(0.03)
        for _ in range(times):
            self.button(True, button)
            time.sleep(0.02)
            self.button(False, button)
            time.sleep(0.04)

    def scroll(self, dx=0, dy=0, notches=0):
        """`notches` turns a mouse wheel; `dx` and `dy` move two fingers on a touchpad."""
        self.wire.send(self.mouse, 5, struct.pack("<I", 0 if notches else 1))
        if notches:
            self.wire.send(self.mouse, 7, struct.pack("<IIii", self.now(), 0, notches * 15 * 256, notches))
        for axis, value in ((1, dx), (0, dy)):
            if value and not notches:
                self.wire.send(self.mouse, 3, struct.pack("<IIi", self.now(), axis, round(value * 256)))
        self.wire.send(self.mouse, 4)

    def hold(self, *names):
        self.wire.send(self.board, 2, struct.pack("<IIII", sum(MODIFIERS[n] for n in names), 0, 0, 0))

    def key(self, chord, pause=0.03):
        """Presses a key such as `r`, `Escape` or `ctrl+shift+z`."""
        *held, name = chord.split("+") if chord != "+" else ["shift", "="]
        for h in held:
            self.wire.send(self.board, 1, struct.pack("<III", self.now(), KEYS[h], 1))
        if held:
            self.hold(*held)
        self.wire.send(self.board, 1, struct.pack("<III", self.now(), KEYS[name], 1))
        self.wire.send(self.board, 1, struct.pack("<III", self.now(), KEYS[name], 0))
        for h in held:
            self.wire.send(self.board, 1, struct.pack("<III", self.now(), KEYS[h], 0))
        if held:
            self.hold()
        time.sleep(pause)

    def type(self, text):
        for c in text:
            if c == " ":
                self.key("Space", 0.01)
            elif c == "\n":
                self.key("Enter", 0.01)
            elif c in SHIFTED:
                self.key("shift+" + SHIFTED[c], 0.01)
            elif c.isupper():
                self.key("shift+" + c.lower(), 0.01)
            else:
                self.key(c, 0.01)


class Picture:
    """A screenshot, read from PNG."""

    def __init__(self, path):
        data = Path(path).read_bytes()
        at, packed = 8, b""
        while at < len(data):
            size, kind = struct.unpack_from(">I4s", data, at)
            body = data[at + 8 : at + 8 + size]
            if kind == b"IHDR":
                self.width, self.height, depth, color = struct.unpack_from(">IIBB", body)
                assert depth == 8 and color in (2, 6), "grim writes RGB"
                self.channels = 3 if color == 2 else 4
            if kind == b"IDAT":
                packed += body
            at += size + 12
        raw, stride = zlib.decompress(packed), self.width * self.channels
        self.rows, above = [], bytearray(stride)
        for y in range(self.height):
            kind, row = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)])
            self.unfilter(kind, row, above, self.channels)
            self.rows.append(row)
            above = row

    @staticmethod
    def unfilter(kind, row, above, n):
        if kind == 0:
            return
        for i in range(len(row)):
            a = row[i - n] if i >= n else 0
            b = above[i]
            if kind == 1:
                add = a
            elif kind == 2:
                add = b
            elif kind == 3:
                add = (a + b) // 2
            else:
                c = above[i - n] if i >= n else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                add = a if pa <= pb and pa <= pc else b if pb <= pc else c
            row[i] = (row[i] + add) & 255

    def pixel(self, x, y):
        return tuple(self.rows[y][x * self.channels : x * self.channels + 3])

    def ink(self, x, y, w, h, paper=(255, 255, 255)):
        """How many pixels of a part are not `paper`."""
        return sum(self.pixel(i, j) != paper for j in range(y, y + h) for i in range(x, x + w))


class Desktop:
    def __init__(self, width=1600, height=1000, scale=1, refresh=60, home=None):
        self.width, self.height, self.scale = width, height, scale
        self.folder = Path(tempfile.mkdtemp(prefix="cutboard-e2e-"))
        self.home = Path(home) if home else self.folder / "home"
        self.home.mkdir(parents=True, exist_ok=True)
        self.programs = []
        (self.folder / "config").write_text(
            f"output HEADLESS-1 mode --custom {width}x{height}@{refresh}Hz scale {scale}\n"
            "default_border none\nfocus_follows_mouse no\nxwayland disable\n"
        )
        keep = {k: os.environ[k] for k in ("PATH", "LANG", "LIBGL_ALWAYS_SOFTWARE", "LD_LIBRARY_PATH") if k in os.environ}
        self.env = keep | {
            "HOME": str(self.home), "XDG_RUNTIME_DIR": str(self.folder), "XDG_CONFIG_HOME": str(self.home / "config"),
            "XDG_DATA_HOME": str(self.home / "data"), "XDG_STATE_HOME": str(self.home / "state"), "XDG_CACHE_HOME": str(self.home / "cache"),
            "XDG_CURRENT_DESKTOP": "sway", "DBUS_SESSION_BUS_ADDRESS": "disabled:",
        }
        os.chmod(self.folder, 0o700)
        log = open(self.folder / "sway.log", "w")
        self.sway = subprocess.Popen(
            ["sway", "-c", str(self.folder / "config")], stdout=log, stderr=log, start_new_session=True,
            env=self.env | {"WLR_BACKENDS": "headless", "WLR_LIBINPUT_NO_DEVICES": "1"},
        )
        self.dialogs = self.folder / "dialogs.log"
        self.answer = self.folder / "answer"
        tools = self.folder / "bin"
        tools.mkdir()
        # Stands in for the file dialog, which is a window of another program: gives the path in `answer`.
        (tools / "zenity").write_text(f'#!/bin/sh\n[ "$1" = --version ] && {{ echo 4.0.0; exit 0; }}\necho "$@" >> {self.dialogs}\ncat {self.answer} 2>/dev/null\n')
        os.chmod(tools / "zenity", 0o755)
        self.env["PATH"] = f"{tools}:{self.env['PATH']}"
        display = self.wait_for(lambda: next((p for p in self.folder.glob("wayland-*") if p.suffix != ".lock"), None), "sway")
        self.wait_for(lambda: next(self.folder.glob("sway-ipc.*.sock"), None), "sway")
        self.env |= {"WAYLAND_DISPLAY": display.name, "SWAYSOCK": str(next(self.folder.glob("sway-ipc.*.sock")))}
        self.hands = self.wait_for(lambda: self.try_hands(display), "the virtual mouse")

    def try_hands(self, display):
        with contextlib.suppress(OSError, KeyError):
            return Hands(display, round(self.width / self.scale), round(self.height / self.scale))

    @staticmethod
    def wait_for(ready, what, seconds=10):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if found := ready():
                return found
            time.sleep(0.02)
        raise TimeoutError(f"no {what} after {seconds} s")

    def start(self, *command, **options):
        log = open(self.folder / f"program-{len(self.programs)}.log", "w+")
        program = subprocess.Popen([str(c) for c in command], env=self.env | options.pop("env", {}), stdout=log, stderr=log, start_new_session=True, **options)
        program.log = log
        self.programs.append(program)
        return program

    def output(self, program):
        program.log.flush()
        return Path(program.log.name).read_text()

    def run(self, *command, **options):
        return subprocess.run([str(c) for c in command], env=self.env, capture_output=True, text=True, timeout=30, **options)

    def windows(self):
        import json

        found = []

        def walk(node):
            if node.get("app_id"):
                found.append(node)
            for child in node.get("nodes", []) + node.get("floating_nodes", []):
                walk(child)

        walk(json.loads(self.run("swaymsg", "-t", "get_tree").stdout))
        return found

    def choose(self, path):
        """What the next file dialogs answer; `None` cancels them."""
        self.answer.write_text(f"{path}\n" if path else "")

    def title(self):
        return next((w["name"] for w in self.windows() if w["name"] != "source"), None)

    def shot(self, path):
        done = self.run("grim", path)
        assert done.returncode == 0, done.stderr
        return Picture(path)

    def close(self):
        for program in self.programs + [self.sway]:
            if program.poll() is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(program.pid, signal.SIGTERM)
                try:
                    program.wait(5)
                except subprocess.TimeoutExpired:
                    os.killpg(program.pid, signal.SIGKILL)
                    program.wait()
        shutil.rmtree(self.folder)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()
