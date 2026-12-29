"""Live web pages in a drawing, tried with a mouse and a keyboard against pages served from this computer.

    blood build web.demo.main -o build/web-demo
    python3 scripts/e2e/web.py [folder for screenshots]
"""

import http.server
import json
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from desktop import Desktop, RIGHT

DEMO = Path("build/web-demo")
SILENT = {"PULSE_SERVER": "unix:/nonexistent", "PIPEWIRE_REMOTE": "none"}

PAGE = """<!doctype html><title>Test page</title>
<style>body{margin:0;background:#d3f9d8;font:16px sans-serif}#v{position:fixed;right:10px;bottom:10px;width:80px;height:40px;background:#364fc7}
#w:hover{background:#f00}*{box-sizing:border-box}input,button,select,#s,a,#w{position:absolute}</style>
<input id=i style="left:20px;top:20px;width:200px;height:30px">
<input id=j style="left:20px;top:260px;width:200px;height:30px">
<input id=c type=color value="#112233" style="left:280px;top:200px;width:60px;height:40px">
<button id=b style="left:20px;top:70px;width:100px;height:30px">Press</button>
<select id=o style="left:140px;top:70px;width:100px;height:30px"><option>One<option>Two<option>Three</select>
<a id=a href="/other" target=_blank style="left:260px;top:20px;width:100px;height:30px;background:#fff">Outside</a>
<a id=d href="/file.zip" style="left:260px;top:70px;width:100px;height:30px;background:#fff">Download</a>
<input id=pick type=file multiple style="left:260px;top:120px;width:220px;height:30px">
<button id=f style="left:380px;top:20px;width:100px;height:30px">Full</button>
<div id=w style="left:380px;top:70px;width:100px;height:30px;background:#fff;cursor:pointer">Hover</div>
<div id=s style="left:20px;top:120px;width:200px;height:120px;overflow:auto;background:#fff"><div style="height:2000px">Scroll</div></div>
<div id=v></div>
<script>
const say = (what, detail) => fetch('/say', {method: 'POST', body: JSON.stringify([what, detail])})
const $ = id => document.getElementById(id)
$('i').oninput = e => say('input', $('i').value)
$('j').oninput = e => say('second', $('j').value)
$('c').onchange = e => say('color', $('c').value)
$('b').onclick = e => say('click', e.isTrusted)
$('o').onchange = e => say('select', $('o').value)
$('pick').onchange = async e => say('upload', await Promise.all(
  [...e.target.files].map(async f => [f.name, await f.text()])
))
$('w').onmouseenter = e => say('hover', 1)
$('a').onmouseenter = e => say('over-link', 1)
$('s').onscroll = e => say('scroll', $('s').scrollTop)
$('f').onclick = e => document.documentElement.requestFullscreen()
document.onfullscreenchange = e => { say('fullscreen', !!document.fullscreenElement); document.body.style.background = document.fullscreenElement ? '#ffd43b' : '' }
onkeydown = e => say('key', [e.ctrlKey, e.shiftKey, e.key, e.code])
onmousedown = e => say('down', [e.button, Math.round(e.clientX), Math.round(e.clientY), e.detail])
onmouseup = e => say('up', [e.button, Math.round(e.clientX), Math.round(e.clientY)])
oncontextmenu = e => say('context', e.isTrusted)
onblur = e => say('blur', 1)
onfocus = e => say('focus', 1)
oncopy = e => say('copy', String(getSelection()))
onpaste = e => say('paste', e.clipboardData.getData('text/plain'))
navigator.geolocation?.getCurrentPosition(() => say('place', 'given'), e => say('place', e.code))
Notification?.requestPermission().then(r => say('notify', r))
fetch('file:///etc/passwd').then(() => say('file', 'read'), () => say('file', 'refused'))
let storage = 'kept'
try { localStorage.visits = 1 } catch { storage = 'refused' }
say('ready', [innerWidth, innerHeight, storage, document.referrer])
</script>"""


class Site(http.server.ThreadingHTTPServer):
    """Serves the test page and keeps what it says."""

    def __init__(self):
        self.said, self.asked = [], []
        site = self

        class Answer(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                site.asked.append(self.path)
                body = PAGE.encode() if self.path.startswith("/page") else b"other"
                self.send_response(200)
                self.send_header("Content-Type", "application/zip" if self.path.endswith(".zip") else "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                site.said.append(tuple(json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()

            def log_message(self, *_):
                pass

        super().__init__(("127.0.0.1", 0), Answer)
        self.address = f"http://127.0.0.1:{self.server_address[1]}"
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def wait(self, what, detail=None, seconds=8):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            for w, d in self.said:
                if w == what and (detail is None or d == detail):
                    return d
            time.sleep(0.02)
        raise AssertionError(f"the page never said {what} {detail}; it said {self.said} and asked for {self.asked}")


# The first element is at (60, 120) and 500 by 320, and its page starts 2 further right.
def at(x, y):
    return 62 + x, 120 + y


def try_page(desk, site, shots):
    program = desk.start(DEMO, "--data", desk.folder / "pages", "--site", site.address, site.address + "/page", env=SILENT)
    hands = desk.hands
    log = lambda: desk.output(program)
    logged = lambda text: desk.wait_for(lambda: text in log(), text)
    size = site.wait("ready", seconds=20)
    assert size[0] > 480 and size[1:] == [320, "refused", "http://canvas.localhost/"], size
    background = (211, 249, 216)
    desk.wait_for(lambda: desk.pixel(*at(300, 180)) == background, "page on the canvas")
    desk.shot(shots / "page.png")

    # Until it is active, the page gets nothing.
    hands.click(*at(100, 35))
    hands.type("no")
    logged("canvas key o")
    assert not [s for s in site.said if s[0] in ("down", "key", "input")], site.said
    assert "canvas key n" in log()

    hands.click(310, 280)
    hands.move(*at(100, 35))
    # A computer that draws the page itself takes a while until it is active.
    time.sleep(1)
    # Type right after the press, both on first focus and when switching fields.
    hands.button(True)
    hands.button(False)
    hands.type("Hello, you")
    site.wait("down", [0, 100, 35, 1])
    site.wait("input", "Hello, you")
    site.wait("key", [False, True, "H", "KeyH"])
    hands.key("Backspace")
    site.wait("input", "Hello, yo")
    hands.key("ctrl+a")
    hands.key("ctrl+c")
    hands.key("End")
    hands.key("ctrl+v")
    site.wait("input", "Hello, yoHello, yo")
    hands.key("ctrl+z")
    desk.shot(shots / "typed.png")
    hands.move(*at(100, 275))
    hands.button(True)
    hands.button(False)
    hands.type("next")
    site.wait("second", "next")

    # Type immediately after each press. A late acknowledgement of the previous press
    # must not send the first letter to the field we just left.
    for name, y, text in (("input", 35, "one"), ("second", 275, "two"), ("input", 35, "three"), ("second", 275, "four")):
        hands.move(*at(100, y))
        hands.button(True)
        hands.button(False)
        hands.key("ctrl+a", pause=0)
        hands.type(text)
        site.wait(name, text)

    # Compare the swatch on the system palette with both the page's value and its pixels.
    hands.click(*at(310, 220))
    picker = lambda: next((w["rect"] for w in desk.windows() if w["name"] == "Cutboard" and w["focused"]), None)
    rect = desk.wait_for(picker, "colour picker")
    middle = rect["x"] + rect["width"] // 2, rect["y"] + rect["height"] // 2

    def swatch():
        rgb = desk.pixel(*middle)
        return rgb if max(rgb) - min(rgb) > 80 else None

    rgb = desk.wait_for(swatch, "palette swatch")
    desk.shot(shots / "color.png")
    hands.click(*middle, times=2)
    site.wait("color", "#%02x%02x%02x" % rgb)
    desk.wait_for(lambda: desk.pixel(*at(295, 220)) == rgb, "new colour on the canvas")

    hands.click(*at(70, 85))
    site.wait("click", True)
    hands.click(*at(310, 220))
    desk.wait_for(picker, "colour picker again")
    hands.key("Escape")
    desk.wait_for(lambda: len(desk.windows()) == 1, "closed colour picker")
    desk.wait_for(lambda: desk.pixel(*at(295, 220)) == rgb, "unchanged colour after Escape")
    assert len([w for w, _ in site.said if w == "color"]) == 1
    hands.move(*at(430, 85))
    site.wait("hover")
    logged("Cursor.Pointer")
    hands.move(*at(100, 180))
    hands.scroll(dy=60)
    site.wait("scroll")
    top = [d for w, d in site.said if w == "scroll"][-1]
    hands.scroll(notches=1)
    desk.wait_for(lambda: any(w == "scroll" and d > top for w, d in site.said), "mouse wheel scroll", seconds=8)

    # The menu covers the green background just to the right of the scrolling box.
    def choices_visible():
        return desk.pixel(*at(229, 150)) != background

    def open_choices():
        hands.click(*at(190, 85))
        desk.wait_for(choices_visible, "visible choices")

    open_choices()
    desk.shot(shots / "options.png")
    hands.key("ArrowDown")
    hands.key("Enter")
    site.wait("select", "Two")
    desk.wait_for(lambda: not choices_visible(), "choices closed on Enter")
    open_choices()
    hands.key("Escape")
    desk.wait_for(lambda: not choices_visible(), "choices closed on Escape")
    assert "canvas key Escape" not in log(), "Escape closes the choices first"
    open_choices()
    desk.shot(shots / "choices.png")
    hands.click(*at(190, 170))
    site.wait("select", "Three")

    hands.click(*at(100, 200), button=RIGHT)
    site.wait("context", True)
    desk.shot(shots / "menu.png")

    hands.move(*at(310, 35))
    site.wait("over-link")
    hands.click(*at(310, 35))
    logged(f"Request.OpenUrl {{ 0: {site.address}/other }}")
    assert "/other" not in site.asked, "a link left the page"
    desk.choose(None)
    hands.click(*at(310, 85))
    logged("file dialog cancelled")
    assert not list(desk.home.rglob("*.zip")), "a download was kept"
    files = [["a 5%.txt", "first file"], ["b.txt", "second file"]]
    for name, text in files:
        (desk.home / name).write_text(text)
    desk.choose("\n".join(str(desk.home / name) for name, _ in files))
    hands.click(*at(300, 132))
    site.wait("upload", files)
    saved = desk.home / "kept result 5%.zip"
    desk.choose(saved)
    hands.click(*at(310, 85))
    desk.wait_for(lambda: saved.is_file() and saved.read_bytes() == b"other", "download at the chosen path")

    hands.click(*at(430, 35))
    site.wait("fullscreen", True)
    time.sleep(0.6)
    desk.shot(shots / "fullscreen.png")
    hands.key("Escape")
    site.wait("fullscreen", False)
    time.sleep(0.5)
    desk.shot(shots / "after.png")
    assert site.wait("place") == 1 and site.wait("file") == "refused" and site.wait("notify") == "denied", site.said

    hands.click(310, 280)
    hands.key("Escape")
    logged("canvas key Escape")
    before = len(site.said)
    hands.type("x")
    logged("canvas key x")
    assert not [s for s in site.said[before:] if s[0] == "key"], site.said
    hands.key("q")
    program.wait(5)
    return log()


def main():
    shots = Path(sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp())
    shots.mkdir(parents=True, exist_ok=True)
    site = Site()
    with Desktop(1200, 640) as desk:
        try:
            print(try_page(desk, site, shots))
        except BaseException:
            desk.shot(shots / "failed.png")
            for program in desk.programs:
                print(desk.output(program)[-4000:])
            raise
    print("passed")


if __name__ == "__main__":
    main()
