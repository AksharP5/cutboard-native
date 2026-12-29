"""The desktop of a Windows computer: its windows, screen, mouse, keyboard and clipboard. Needs nothing but Python.
It uses the real desktop of whoever runs it, so only run it on a computer that nobody is using, such as a CI runner."""

import ctypes
import os
import subprocess
import time
from ctypes import wintypes

from desktop import Picture

user, gdi, kernel = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("gdi32"), ctypes.WinDLL("kernel32", use_last_error=True)
user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
COMMAND = "ctrl"
LEFT, RIGHT = "left", "right"

for name, result, *arguments in (
    ("GetDC", wintypes.HDC, wintypes.HWND), ("ReleaseDC", ctypes.c_int, wintypes.HWND, wintypes.HDC),
    ("SetClipboardData", wintypes.HANDLE, wintypes.UINT, wintypes.HANDLE), ("GetClipboardData", wintypes.HANDLE, wintypes.UINT),
    ("PostMessageW", wintypes.BOOL, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM), ("OpenClipboard", wintypes.BOOL, wintypes.HWND),
    ("GetForegroundWindow", wintypes.HWND), ("GetDpiForWindow", wintypes.UINT, wintypes.HWND),
    ("MoveWindow", wintypes.BOOL, wintypes.HWND, *[ctypes.c_int] * 4, wintypes.BOOL),
):
    getattr(user, name).restype, getattr(user, name).argtypes = result, arguments
for name, result, *arguments in (
    ("CreateCompatibleDC", wintypes.HDC, wintypes.HDC), ("CreateCompatibleBitmap", wintypes.HBITMAP, wintypes.HDC, ctypes.c_int, ctypes.c_int),
    ("SelectObject", wintypes.HGDIOBJ, wintypes.HDC, wintypes.HGDIOBJ), ("DeleteDC", wintypes.BOOL, wintypes.HDC), ("DeleteObject", wintypes.BOOL, wintypes.HGDIOBJ),
    ("BitBlt", wintypes.BOOL, wintypes.HDC, *[ctypes.c_int] * 4, wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD),
    ("GetDIBits", ctypes.c_int, wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT),
):
    getattr(gdi, name).restype, getattr(gdi, name).argtypes = result, arguments
for name, result, *arguments in (
    ("GlobalAlloc", wintypes.HGLOBAL, wintypes.UINT, ctypes.c_size_t), ("GlobalLock", ctypes.c_void_p, wintypes.HGLOBAL),
    ("GlobalUnlock", wintypes.BOOL, wintypes.HGLOBAL), ("GlobalSize", ctypes.c_size_t, wintypes.HGLOBAL),
):
    getattr(kernel, name).restype, getattr(kernel, name).argtypes = result, arguments


class MouseInput(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("data", wintypes.DWORD), ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class KeyInput(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class AnyInput(ctypes.Union):
    _fields_ = [("mouse", MouseInput), ("key", KeyInput)]


class Input(ctypes.Structure):
    _fields_ = [("kind", wintypes.DWORD), ("of", AnyInput)]


ROWS = {2: "1234567890-=", 16: "qwertyuiop[]", 30: "asdfghjkl;'`", 43: "\\zxcvbnm,./"}
SCANS = {c: first + i for first, row in ROWS.items() for i, c in enumerate(row)} | {
    "Escape": 1, "Backspace": 14, "Tab": 15, "Enter": 28, "ctrl": 29, "shift": 42, "alt": 56, "Space": 57, "F4": 62, "F2": 60, "F11": 87,
    "Home": 0x147, "Up": 0x148, "PageUp": 0x149, "Left": 0x14B, "Right": 0x14D, "End": 0x14F, "Down": 0x150, "PageDown": 0x151, "Delete": 0x153, "super": 0x15B,
    # What switches a Japanese input method on and off.
    "Kanji": 41,
}
SHIFTED = dict(zip('!@#$%^&*()_+{}:"~|<>?', "1234567890-=[];'`\\,./"))


def send(kind, **fields):
    item = Input(kind=kind)
    part = item.of.key if kind else item.of.mouse
    for name, value in fields.items():
        setattr(part, name, value)
    if user.SendInput(1, ctypes.byref(item), ctypes.sizeof(item)) != 1:
        raise OSError(f"input was refused: {ctypes.get_last_error()}")


class Hands:
    at = (0, 0)

    def move(self, x, y):
        self.at = (x, y)
        w, h = user.GetSystemMetrics(0), user.GetSystemMetrics(1)
        send(0, dx=round((x + 0.5) * 65536 / w), dy=round((y + 0.5) * 65536 / h), flags=0x8001)

    def button(self, down, button=LEFT):
        send(0, flags={LEFT: 2, RIGHT: 8}[button] * (1 if down else 2))

    def scroll(self, notches):
        """Turns the wheel towards the person."""
        send(0, flags=0x800, data=(-120 * notches) & 0xFFFFFFFF)

    def press(self, name, down=True):
        scan = SCANS[name]
        send(1, scan=scan & 0xFF, flags=8 | (scan >> 8) | (0 if down else 2))

    def character(self, c):
        """One that has no key."""
        raw = c.encode("utf-16-le")
        for up in (0, 2):
            for i in range(0, len(raw), 2):
                send(1, scan=int.from_bytes(raw[i : i + 2], "little"), flags=4 | up)


class Window:
    def __init__(self, handle):
        self.handle = handle
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(handle, ctypes.byref(pid))
        self.pid = pid.value
        text = ctypes.create_unicode_buffer(512)
        user.GetWindowTextW(handle, text, 512)
        self.title = text.value
        user.GetClassNameW(handle, text, 512)
        self.kind = text.value
        box, corner = wintypes.RECT(), wintypes.POINT()
        user.GetClientRect(handle, ctypes.byref(box))
        user.ClientToScreen(handle, ctypes.byref(corner))
        # What the program draws on, in pixels of the screen.
        self.x, self.y, self.width, self.height = corner.x, corner.y, box.right, box.bottom
        self.scale = user.GetDpiForWindow(handle) / 96


def windows():
    """Front to back."""
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(handle, _):
        if user.IsWindowVisible(handle):
            found.append(Window(handle))
        return True

    user.EnumWindows(each, 0)
    return found


def place(window, x, y, width, height):
    user.MoveWindow(window.handle, x, y, width, height, True)


def automation(window, condition, action):
    """Initially only the window may be visible to UI Automation."""
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", f"""
        using namespace System.Windows.Automation
        $ErrorActionPreference = "Stop"
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        $condition = [PropertyCondition]::new({condition})
        $until = (Get-Date).AddSeconds(10)
        do {{
            $window = [AutomationElement]::FromHandle([IntPtr]{window.handle})
            $control = $window.FindFirst([TreeScope]::Descendants, $condition)
            if ($control) {{
                {action}
                exit 0
            }}
            Start-Sleep -Milliseconds 100
        }} while ((Get-Date) -lt $until)
        throw "Control missing from the UI Automation tree"
    """], capture_output=True, encoding="utf-8", timeout=25)
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def press_rectangle(window):
    automation(window, '[AutomationElement]::NameProperty, "Rectangle"', """
        $control.SetFocus()
        $control.GetCurrentPattern([TogglePattern]::Pattern).Toggle()
    """)


def selected_text(window):
    return automation(window, "[AutomationElement]::ControlTypeProperty, [ControlType]::Edit", """
        $control.GetCurrentPattern([TextPattern]::Pattern).GetSelection()[0].GetText(-1)
    """)


def ask_to_close(window):
    user.PostMessageW(window.handle, 0x10, 0, 0)


def look(x=0, y=0, width=0, height=0):
    """The screen, or a part of it."""
    width, height = width or user.GetSystemMetrics(0), height or user.GetSystemMetrics(1)
    screen = user.GetDC(None)
    copy = gdi.CreateCompatibleDC(screen)
    bitmap = gdi.CreateCompatibleBitmap(screen, width, height)
    before = gdi.SelectObject(copy, bitmap)
    # SRCCOPY | CAPTUREBLT
    gdi.BitBlt(copy, 0, 0, width, height, screen, x, y, 0x40CC0020)
    gdi.SelectObject(copy, before)
    head = (ctypes.c_uint32 * 10)(40, width, -height & 0xFFFFFFFF, 1 | 32 << 16)
    raw = (ctypes.c_char * (width * height * 4))()
    gdi.GetDIBits(screen, bitmap, 0, height, raw, head, 0)
    gdi.DeleteObject(bitmap)
    gdi.DeleteDC(copy)
    user.ReleaseDC(None, screen)
    rgb = bytearray(width * height * 3)
    for i in range(3):
        rgb[i::3] = raw.raw[2 - i :: 4]
    return Picture(b"P6\n%d %d\n255\n" % (width, height) + rgb)


def clipboard_format(kind):
    return {"text": 13}.get(kind) or user.RegisterClipboardFormatW(kind)


def open_clipboard():
    for _ in range(100):
        if user.OpenClipboard(None):
            return
        time.sleep(0.02)
    raise OSError("another program holds the clipboard")


def copy(kind, data):
    """Puts `text`, or the bytes of a format such as `PNG`, on the clipboard."""
    raw = data.replace("\n", "\r\n").encode("utf-16-le") + b"\0\0" if kind == "text" else data
    open_clipboard()
    user.EmptyClipboard()
    memory = kernel.GlobalAlloc(2, len(raw))
    ctypes.memmove(kernel.GlobalLock(memory), raw, len(raw))
    kernel.GlobalUnlock(memory)
    user.SetClipboardData(clipboard_format(kind), memory)
    user.CloseClipboard()


def copied(kind):
    """What is on the clipboard as this kind, or nothing."""
    open_clipboard()
    try:
        memory = user.GetClipboardData(clipboard_format(kind))
        if not memory:
            return None
        raw = ctypes.string_at(kernel.GlobalLock(memory), kernel.GlobalSize(memory))
        kernel.GlobalUnlock(memory)
        return raw.decode("utf-16-le").split("\0")[0].replace("\r\n", "\n") if kind == "text" else raw
    finally:
        user.CloseClipboard()


def file_dialog(pid):
    return next((w for w in windows() if w.pid == pid and w.kind == "#32770"), None)


def answer_dialog(hands, path, pid):
    """Types the name of a file into the open dialog, whose field for it has the keyboard."""
    hands.key("alt+n")
    hands.type(str(path))
    hands.key("Enter")


def open_file(program, path, home):
    """As a double-click in the Explorer, which starts what is installed for the type."""
    os.environ["CUTBOARD_HOME"] = str(home)
    os.startfile(path)


def kill(pid):
    subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True, check=True)
