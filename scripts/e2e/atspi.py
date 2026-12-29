"""Drive the installed Linux program through AT-SPI on a private display and bus."""

import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from gi.repository import GLib


def wait_for(read, what):
    until = time.monotonic() + 10
    last = None
    while time.monotonic() < until:
        try:
            if result := read():
                return result
        except GLib.Error as error:
            # The old controls can disappear partway through a tree walk.
            last = error
        time.sleep(0.05)
    raise TimeoutError(what) from last


def controls(node):
    yield node
    for child in node:
        if child:
            yield from controls(child)


def exercise():
    import pyatspi as spi

    desktop = spi.Registry.getDesktop(0)

    def find(name, role=None):
        return next((n for n in controls(desktop) if n.name == name and (role is None or n.getRole() == role)), None)

    def press(control):
        action = control.queryAction()
        assert action.getName(0) == "click" and action.doAction(0), control.name

    tool = wait_for(lambda: find("Rectangle", spi.ROLE_TOGGLE_BUTTON), "toolbar")
    window = find("Untitled - Cutboard", spi.ROLE_FRAME).queryComponent().getExtents(spi.DESKTOP_COORDS)
    box = tool.queryComponent().getExtents(spi.DESKTOP_COORDS)
    assert window.x < box.x < box.x + box.width < window.x + window.width
    assert window.y < box.y < box.y + box.height < window.y + window.height
    assert not find("Undo").getState().contains(spi.STATE_ENABLED)
    assert tool.queryComponent().grabFocus()
    wait_for(lambda: tool.getState().contains(spi.STATE_FOCUSED), "keyboard focus")
    press(tool)
    wait_for(lambda: tool.getState().contains(spi.STATE_PRESSED), "selected tool")
    press(find("Help"))
    wait_for(lambda: find("Help", spi.ROLE_DIALOG), "Help dialog")
    assert not find("Rectangle", spi.ROLE_TOGGLE_BUTTON)
    assert find("Rectangle", spi.ROLE_LABEL), "shortcut label"
    press(find("Close"))
    wait_for(lambda: find("Rectangle", spi.ROLE_TOGGLE_BUTTON), "toolbar after closing Help")
    print("AT-SPI selected Rectangle and opened and closed Help")

    def input_event(*args):
        subprocess.run(["xdotool", *args], check=True, timeout=5)

    def focused_text():
        for node in controls(desktop):
            if node.getState().contains(spi.STATE_FOCUSED) and "Text" in node.get_interfaces():
                return node.queryText()

    input_event("search", "--onlyvisible", "--name", "Cutboard", "windowfocus")
    input_event("key", "ctrl+f")
    search = wait_for(focused_text, "search field")
    input_event("type", "green red blue")
    input_event("key", "ctrl+shift+Left")
    wait_for(lambda: search.getNSelections() == 1 and search.getSelection(0) == (10, 14), "selected word")
    assert search.getText(0, -1) == "green red blue" and search.caretOffset == 10
    assert search.setSelection(0, 6, 9)
    wait_for(lambda: search.getSelection(0) == (6, 9), "AT-SPI selection")
    input_event("type", "pink")
    wait_for(lambda: search.getText(0, -1) == "green pink blue", "replace the selected word")

    input_event("key", "--delay", "80", "Escape", "Escape", "t")
    input_event("mousemove", str(window.x + 540), str(window.y + 420), "click", "1")
    canvas = wait_for(focused_text, "canvas text")
    input_event("type", "one")
    input_event("key", "Return")
    input_event("type", "second word")
    wait_for(lambda: canvas.getText(0, -1) == "one\nsecond word", "multiline text")
    x, y, width, height = canvas.getCharacterExtents(11, spi.DESKTOP_COORDS)
    assert width > 0 and y >= canvas.getCharacterExtents(1, spi.DESKTOP_COORDS)[1] + height
    left = x + width // 4
    middle = y + height // 2
    assert canvas.getOffsetAtPoint(left, middle, spi.DESKTOP_COORDS) == 11
    input_event("mousemove", str(left), str(middle), "click", "1")
    wait_for(lambda: canvas.caretOffset == 11, "click the letter w in its reported position")
    assert canvas.setCaretOffset(4)
    wait_for(lambda: canvas.caretOffset == 4, "AT-SPI caret at the start of the second line")
    input_event("type", "the ")
    wait_for(lambda: canvas.getText(0, -1) == "one\nthe second word", "insert at the AT-SPI caret")
    print("AT-SPI read and selected text in Search and moved the caret in a drawing")


def main():
    if len(sys.argv) == 2:
        with tempfile.TemporaryDirectory() as home:
            env = dict(HOME=home, CUTBOARD_HOME=f"{home}/data", PATH=os.environ["PATH"], LANG="C.UTF-8",
                       XDG_RUNTIME_DIR=home, GSETTINGS_BACKEND="memory", SDL_VIDEODRIVER="x11", SDL_RENDER_DRIVER="software")
            subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 1440x900x24", "dbus-run-session", "--",
                            sys.executable, str(Path(__file__).resolve()), str(Path(sys.argv[1]).resolve()), "--isolated"],
                           env=env, cwd=home, check=True, timeout=60)
        return
    if sys.argv[2:] != ["--isolated"]:
        sys.exit("usage: atspi.py PROGRAM")
    subprocess.run(["gdbus", "call", "--session", "--dest", "org.a11y.Bus", "--object-path", "/org/a11y/bus",
                    "--method", "org.freedesktop.DBus.Properties.Set", "org.a11y.Status", "IsEnabled", "<true>"], check=True)
    with subprocess.Popen([sys.argv[1]]) as app:
        try:
            exercise()
        finally:
            app.terminate()
        assert app.wait(timeout=10) == 0


if __name__ == "__main__":
    main()
