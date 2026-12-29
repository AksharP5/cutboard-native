"""The desktop of a Mac: its windows, screen, mouse, keyboard and clipboard. Needs nothing but Python and what macOS has.
Whoever runs it must be allowed to control the computer and to record the screen, as GitHub's runners are. It uses the real desktop,
so only run it on a computer that nobody is using."""

import ctypes
import ctypes.util
import os
import signal
import subprocess
import tempfile
import time
from pathlib import Path

from desktop import Picture

graphics = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
core = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
COMMAND = "super"
LEFT, RIGHT = "left", "right"
Ref = ctypes.c_void_p


class Point(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class Rect(ctypes.Structure):
    _fields_ = [("at", Point), ("size", Point)]


for library, name, result, *arguments in (
    (graphics, "CGEventCreateMouseEvent", Ref, Ref, ctypes.c_uint32, Point, ctypes.c_uint32), (graphics, "CGEventCreateKeyboardEvent", Ref, Ref, ctypes.c_uint16, ctypes.c_bool),
    (graphics, "CGEventCreateScrollWheelEvent2", Ref, Ref, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32, ctypes.c_int32, ctypes.c_int32),
    (graphics, "CGEventSetFlags", None, Ref, ctypes.c_uint64), (graphics, "CGEventSetIntegerValueField", None, Ref, ctypes.c_uint32, ctypes.c_int64),
    (graphics, "CGEventKeyboardSetUnicodeString", None, Ref, ctypes.c_ulong, ctypes.c_char_p), (graphics, "CGEventPost", None, ctypes.c_uint32, Ref),
    (graphics, "CGWindowListCopyWindowInfo", Ref, ctypes.c_uint32, ctypes.c_uint32), (graphics, "CGRectMakeWithDictionaryRepresentation", ctypes.c_bool, Ref, ctypes.POINTER(Rect)),
    (graphics, "CGDisplayPixelsWide", ctypes.c_size_t, ctypes.c_uint32), (graphics, "CGMainDisplayID", ctypes.c_uint32), (graphics, "AXIsProcessTrusted", ctypes.c_bool),
    (graphics, "CGPreflightScreenCaptureAccess", ctypes.c_bool),
    (core, "CFRelease", None, Ref), (core, "CFArrayGetCount", ctypes.c_long, Ref), (core, "CFArrayGetValueAtIndex", Ref, Ref, ctypes.c_long),
    (core, "CFDictionaryGetValue", Ref, Ref, Ref), (core, "CFNumberGetValue", ctypes.c_bool, Ref, ctypes.c_long, Ref),
    (core, "CFStringCreateWithCString", Ref, Ref, ctypes.c_char_p, ctypes.c_uint32), (core, "CFStringGetCString", ctypes.c_bool, Ref, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32),
):
    getattr(library, name).restype, getattr(library, name).argtypes = result, arguments

SCANS = dict(zip("asdfhgzxcvbqweryt123465=97-80]ou[ip", [*range(10), *range(11, 36)])) | {
    "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
    "Enter": 36, "Tab": 48, "Space": 49, "Backspace": 51, "Escape": 53, "super": 55, "shift": 56, "alt": 58, "ctrl": 59,
    "F2": 120, "F4": 118, "Home": 115, "PageUp": 116, "Delete": 117, "End": 119, "PageDown": 121, "Left": 123, "Right": 124, "Down": 125, "Up": 126,
}
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', "1234567890-=[];'`\\,./"))
FLAGS = {"shift": 0x20002, "ctrl": 0x40001, "alt": 0x80020, "super": 0x100008}


def is_allowed():
    """Whether this may use the mouse and keyboard, and take pictures of the screen."""
    return graphics.AXIsProcessTrusted(), graphics.CGPreflightScreenCaptureAccess()


class Hands:
    def __init__(self):
        self.at, self.down, self.held, self.clicks, self.last = (0, 0), None, 0, 0, (0, None)

    def post(self, event):
        graphics.CGEventSetFlags(event, self.held)
        graphics.CGEventPost(0, event)
        core.CFRelease(event)

    def mouse(self, kind, button):
        event = graphics.CGEventCreateMouseEvent(None, kind, Point(*self.at), button)
        # kCGMouseEventClickState
        graphics.CGEventSetIntegerValueField(event, 1, self.clicks)
        self.post(event)

    def move(self, x, y):
        self.at = (x, y)
        self.mouse({None: 5, LEFT: 6, RIGHT: 7}[self.down], 1 if self.down == RIGHT else 0)

    def button(self, down, button=LEFT):
        if down:
            now = time.monotonic()
            self.clicks = self.clicks + 1 if now - self.last[0] < 0.4 and self.last[1] == self.at else 1
            self.last = (now, self.at)
        self.down = button if down else None
        self.mouse({LEFT: 1, RIGHT: 3}[button] + (0 if down else 1), 1 if button == RIGHT else 0)

    def scroll(self, notches):
        """Turns the wheel towards the person."""
        # kCGScrollEventUnitLine
        self.post(graphics.CGEventCreateScrollWheelEvent2(None, 1, 1, -notches, 0, 0))

    def press(self, name, down=True):
        if name in FLAGS:
            self.held = self.held | FLAGS[name] if down else self.held & ~FLAGS[name]
        self.post(graphics.CGEventCreateKeyboardEvent(None, SCANS[name], down))
        time.sleep(0.004)

    def character(self, c):
        """One that has no key."""
        raw = c.encode("utf-16-le")
        for down in (True, False):
            event = graphics.CGEventCreateKeyboardEvent(None, 0, down)
            graphics.CGEventKeyboardSetUnicodeString(event, len(raw) // 2, raw)
            self.post(event)


def text_of(string):
    room = ctypes.create_string_buffer(2048)
    return room.value.decode() if string and core.CFStringGetCString(string, room, 2048, 0x08000100) else ""


class Window:
    scale = 1

    def __init__(self, about):
        def field(name):
            key = core.CFStringCreateWithCString(None, name, 0x08000100)
            value = core.CFDictionaryGetValue(about, key)
            core.CFRelease(key)
            return value

        def number(name):
            value = ctypes.c_int64()
            core.CFNumberGetValue(field(name), 4, ctypes.byref(value))
            return value.value

        self.pid, self.layer, self.title, self.kind = number(b"kCGWindowOwnerPID"), number(b"kCGWindowLayer"), text_of(field(b"kCGWindowName")), text_of(field(b"kCGWindowOwnerName"))
        box = Rect()
        graphics.CGRectMakeWithDictionaryRepresentation(field(b"kCGWindowBounds"), ctypes.byref(box))
        # What the program draws on, below the title bar, in points.
        self.x, self.y, self.width, self.height = round(box.at.x), round(box.at.y) + TITLE_BAR, round(box.size.x), round(box.size.y) - TITLE_BAR


TITLE_BAR = 28


def windows():
    """Front to back."""
    # On the screen, without those of the desktop.
    every = graphics.CGWindowListCopyWindowInfo(1 | 16, 0)
    found = [Window(core.CFArrayGetValueAtIndex(every, i)) for i in range(core.CFArrayGetCount(every))]
    core.CFRelease(every)
    return [w for w in found if w.layer == 0]


def script(words, check=True):
    done = subprocess.run(["osascript", "-e", words], capture_output=True, text=True, timeout=30)
    assert not check or done.returncode == 0, done.stderr
    return done.stdout.strip()


def of_process(pid, words):
    return script(f'tell application "System Events" to tell (first process whose unix id is {pid}) to {words}')


def place(window, x, y, width, height):
    of_process(window.pid, f"set position of window 1 to {{{x}, {y + 30}}}")
    of_process(window.pid, f"set size of window 1 to {{{width}, {height}}}")


def press_rectangle(window):
    """Ask System Events to press the accessible tool, without sending mouse or key input."""
    script(f'''tell application "System Events" to tell (first process whose unix id is {window.pid})
        repeat 50 times
            set controls to get entire contents of window 1
            repeat with el in controls
                if name of el is "Rectangle" or description of el is "Rectangle" then
                    perform action "AXPress" of el
                    return
                end if
            end repeat
            delay 0.1
        end repeat
        error "Rectangle missing from the accessibility tree"
    end tell''')


def selected_text(window):
    return script(f'''tell application "System Events" to tell (first process whose unix id is {window.pid})
        repeat 50 times
            set controls to get entire contents of window 1
            repeat with el in controls
                if role of el is "AXTextArea" and focused of el then
                    return value of attribute "AXSelectedText" of el
                end if
            end repeat
            delay 0.1
        end repeat
        error "Text editor missing from the accessibility tree"
    end tell''')


def ask_to_close(window):
    of_process(window.pid, "click button 1 of window 1")


def look(x=0, y=0, width=0, height=0):
    """The screen, or a part of it, one pixel for each point."""
    with tempfile.TemporaryDirectory() as folder:
        shot, plain = Path(folder, "a.png"), Path(folder, "a.bmp")
        part = ["-R", f"{x},{y},{width},{height}"] if width else []
        subprocess.run(["screencapture", "-x", *part, shot], check=True, timeout=30)
        wide = width or graphics.CGDisplayPixelsWide(graphics.CGMainDisplayID())
        subprocess.run(["sips", "-s", "format", "bmp", "--resampleWidth", str(wide), shot, "--out", plain], check=True, capture_output=True, timeout=30)
        raw = plain.read_bytes()
    start, bits = int.from_bytes(raw[10:14], "little"), int.from_bytes(raw[28:30], "little") // 8
    w, h = (int.from_bytes(raw[i : i + 4], "little", signed=True) for i in (18, 22))
    stride = (w * bits + 3) // 4 * 4
    rows = [raw[start + i * stride :][: w * bits] for i in range(abs(h))]
    body = b"".join(rows if h < 0 else reversed(rows))
    rgb = bytearray(w * abs(h) * 3)
    for i in range(3):
        rgb[i::3] = body[2 - i :: bits]
    return Picture(b"P6\n%d %d\n255\n" % (w, abs(h)) + rgb)


def copy(kind, data):
    """Puts `text`, or the bytes of a `PNG`, on the clipboard."""
    if kind == "text":
        subprocess.run(["pbcopy"], input=data.encode(), check=True, env={"LANG": "en_US.UTF-8"})
        return
    with tempfile.NamedTemporaryFile(suffix=".png") as file:
        file.write(data)
        file.flush()
        script(f'set the clipboard to (read (POSIX file "{file.name}") as «class PNGf»)')


def copied(kind):
    """What is on the clipboard as this kind, or nothing."""
    if kind == "text":
        return subprocess.run(["pbpaste"], capture_output=True, env={"LANG": "en_US.UTF-8"}).stdout.decode() or None
    data = script("the clipboard as «class PNGf»", check=False)
    return bytes.fromhex(data[len("«data PNGf") : -1]) if data else None


def file_dialog(pid):
    """An open or save panel, which hangs on the window or floats beside it."""
    found = [w for w in windows() if w.pid == pid]
    return found[0] if len(found) > 1 else None


def answer_dialog(hands, path, pid):
    """Types the path into the panel's field for going to a folder."""
    hands.key("cmd+shift+g")
    time.sleep(1)
    hands.key("cmd+a")
    hands.type(str(path))
    time.sleep(0.5)
    hands.key("Enter")
    time.sleep(1.5)
    # Enter does nothing in a panel of SDL's after its field for a folder was used, so press the button.
    of_process(pid, 'click (first button of sheet 1 of window 1 whose name is "Save" or name is "Open")')


def open_file(program, path, home):
    """As a double-click in the Finder."""
    subprocess.run(["open", "--env", f"CUTBOARD_HOME={home}", "-a", program.parents[2], path], check=True, timeout=30)


def kill(pid):
    os.kill(pid, signal.SIGKILL)
