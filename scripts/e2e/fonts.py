"""How smoothly the window moves while installed fonts are searched for characters that few of them have.

python3 scripts/e2e/fonts.py PROGRAM [FOLDER]: opens a drawing with such text out of sight, moves the canvas under a
steady hand until the text is in view, and says how far apart the frames were, first with fonts that are not in memory
and without an index, then again. Pictures go to FOLDER.
"""

import json
import os
import re
import sys
import time
from pathlib import Path

from desktop import MIDDLE, Desktop

FONTS = [Path("/usr/share/fonts"), Path.home() / ".local/share/fonts"]
# Adlam, Egyptian hieroglyphs, and a character no font has.
TEXT = "\U0001e900\U0001e901 \U00013000\U00013001 \u0378"


def forget_fonts():
    """Has the system read the font files from the disk again."""
    for path in (p for folder in FONTS for p in folder.rglob("*") if p.is_file()):
        fd = os.open(path, os.O_RDONLY)
        os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
        os.close(fd)


def drawing():
    common = {"strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid",
              "roughness": 1, "opacity": 100, "angle": 0, "seed": 1, "version": 1, "versionNonce": 1, "isDeleted": False, "groupIds": [],
              "frameId": None, "roundness": None, "boundElements": [], "updated": 1, "link": None, "locked": False}
    boxes = [common | {"id": f"box{i}", "type": "rectangle", "x": 300 + 260 * (i % 12), "y": 200 + 200 * (i // 12), "width": 180, "height": 120} for i in range(36)]
    text = common | {"id": "text", "type": "text", "x": 2300, "y": 330, "width": 400, "height": 90, "text": TEXT, "originalText": TEXT, "fontSize": 72,
                     "fontFamily": 5, "textAlign": "left", "verticalAlign": "top", "containerId": None, "autoResize": True, "lineHeight": 1.25}
    return {"type": "excalidraw", "version": 2, "source": "", "elements": [*boxes, text], "appState": {}, "files": {}}


def commits(log):
    """When the program handed frames to the screen, in ms."""
    found = re.findall(r"^\[(\d+):(\d+):([\d.]+)\] \{EGLSurface.*wl_surface#\d+\.commit", log, re.M)
    return [(int(h) * 3600 + int(m) * 60 + float(s)) * 1000 for h, m, s in found]


def drag(desk, program, name, out):
    log = lambda: desk.output(program)
    desk.hands.move(1500, 600)
    desk.hands.button(True, MIDDLE)
    shown = len(commits(log()))
    began = time.monotonic()
    for i in range(500):
        desk.hands.move(1500 - 2.4 * i, 600 + i % 2)
        time.sleep(max(0, began + (i + 1) * 0.008 - time.monotonic()))
    times = commits(log())[shown:]
    gaps = sorted(b - a for a, b in zip(times, times[1:]))
    desk.hands.button(False, MIDDLE)
    time.sleep(0.3)
    print(f"{name}: {len(times)} frames in {times[-1] - times[0]:.0f} ms, median {gaps[len(gaps) // 2]:.1f} ms apart, 99% {gaps[len(gaps) * 99 // 100]:.1f}, longest {gaps[-1]:.1f}")
    if out:
        desk.shot(out / f"{name}.png")


def main():
    program, out = Path(sys.argv[1]).resolve(), Path(sys.argv[2]) if len(sys.argv) > 2 else None
    with Desktop() as desk:
        (desk.home / "data").mkdir()
        if FONTS[1].is_dir():
            (desk.home / "data/fonts").symlink_to(FONTS[1])
        file = desk.folder / "fonts.excalidraw"
        file.write_text(json.dumps(drawing()))
        for name in ["cold", "again"]:
            running = desk.start(program, file, cwd=Path(__file__).parents[2], env={"WAYLAND_DEBUG": "client"})
            desk.wait_for(desk.windows, "window")
            time.sleep(1)
            if name == "cold":
                forget_fonts()
            drag(desk, running, name, out)
            running.terminate()
            print(f"  ends with {running.wait(5)}")
        index = desk.home / "cache/cutboard/fonts"
        if index.exists():
            print(f"index: {index.stat().st_size} bytes")


main()
