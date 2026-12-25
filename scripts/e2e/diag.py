import json, os, subprocess, sys, tempfile, time, unicodedata
from pathlib import Path
import macos as system
from systems import App, Hands, box, write

shots = Path("shots"); shots.mkdir(exist_ok=True)
folder = Path(tempfile.mkdtemp(prefix="cutboard-e2e-", dir="/tmp")).resolve()
hands = Hands()
sheet = lambda pid: system.of_process(pid, "exists sheet 1 of window 1") == "true"

def enters(name, pid, most=4):
    for n in range(1, most + 1):
        hands.key("Enter"); time.sleep(1.5)
        there = sheet(pid)
        system.look().save(shots / f"{name}-{n}.png")
        print(name, "Enter", n, "panel open:", there, flush=True)
        if not there: return
    system.of_process(pid, 'click button "Cancel" of sheet 1 of window 1'); time.sleep(1)

def goto(path):
    hands.key("cmd+shift+g"); time.sleep(1); hands.key("cmd+a"); hands.type(str(path)); time.sleep(.5)

subprocess.run(["open", "-na", "TextEdit", "--args", "-NSShowAppCentricOpenPanelInsteadOfUntitledFile", "NO"]); time.sleep(4)
edit = next(w for w in system.windows() if w.kind == "TextEdit")
hands.click(edit.x + 60, edit.y + 80); hands.type("hello")
for way in ("plain", "goto"):
    hands.key("cmd+s"); time.sleep(2); system.look().save(shots / f"textedit-{way}-0.png"); print("textedit", way, "panel:", sheet(edit.pid))
    if not sheet(edit.pid): continue
    if way == "plain": hands.type("control")
    else: goto(folder / "control.rtf")
    enters(f"textedit-{way}", edit.pid)
    hands.key("cmd+shift+s"); time.sleep(1)
subprocess.run(["kill", "-9", str(edit.pid)]); time.sleep(1)

for way in ("plain", "goto", "ascii"):
    a = App("/Applications/Cutboard.app/Contents/MacOS/cutboard", folder, shots)
    a.click(500, 540); hands.key("r"); a.drag((300, 200), (400, 300))
    hands.key("cmd+s"); time.sleep(2); print("cutboard", way, "panel:", sheet(a.program.pid))
    system.look().save(shots / f"cutboard-{way}-0.png")
    if way == "plain": hands.type("plain")
    else: goto(folder / ("Drawing é.excalidraw" if way == "goto" else "ascii.excalidraw"))
    enters(f"cutboard-{way}", a.program.pid)
    a.program.kill(); a.program.wait()
print(sorted(ascii(p.name) for p in folder.iterdir()))

name = "Same é.excalidraw"
a = App("/Applications/Cutboard.app/Contents/MacOS/cutboard", folder, shots, write(folder / name, box("a")))
for form in ("NFC", "NFD"):
    done = a.call("ping", file=folder / unicodedata.normalize(form, name)); print(form, done.returncode, ascii(done.stdout[:300]), ascii(done.stderr[:300]))
a.program.kill()
