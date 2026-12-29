"""Opens, saves and closes drawings in the real program, and shares them with other programs, without losing anything.

    python3 scripts/e2e/documents.py [PROGRAM] [--shots FOLDER] [--only NAME]

Runs on a private desktop (see desktop.py). Says what each step came to, and fails when any did.
"""

import hashlib
import json
import os
import signal
import socket
import sys
import time
from pathlib import Path
from urllib.parse import quote

from program import Steps, drop, png


def box(name, x=0, y=0, **more):
    return {"id": name, "type": "rectangle", "x": x, "y": y, "width": 200, "height": 100, "seed": 3, "version": 1, "versionNonce": 1} | more


def write(path, *elements, **more):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": list(elements), "appState": {}, "files": {}} | more))
    return path


def ids(path):
    return [e["id"] for e in json.loads(path.read_text())["elements"] if not e.get("isDeleted")]


def draw(s, x=400, y=600):
    s.hands.key("r")
    s.hands.drag((x, y), (x + 120, y + 80))
    s.hands.key("Escape")


def untitled(d):
    return d.home / "data/cutboard/Untitled.excalidraw"


def cli(d, program, *words):
    done = d.run(program, *words)
    assert done.returncode == 0, (words, done.stdout, done.stderr)
    return done.stdout


def mcp(name, arguments):
    """What a client sends to call one tool."""
    return "".join(json.dumps({"jsonrpc": "2.0", "id": i, "method": m, "params": p}) + "\n" for i, (m, p) in enumerate([
        ("initialize", {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}),
        ("tools/call", {"name": name, "arguments": arguments}),
    ]))


def close(d, title=None):
    d.run("swaymsg", f'[title="^{title}"] kill' if title else "[app_id=.*] kill")


def keeps_itself(d, start):
    """The untitled drawing is saved without being asked, and is there the next time."""
    first = start()
    assert d.title() == "Untitled - Cutboard", d.title()
    draw(first)
    d.wait_for(lambda: untitled(d).exists() and len(ids(untitled(d))) == 1, "saved Untitled")
    draw(first, 700)
    assert first.quit() == 0
    assert len(ids(untitled(d))) == 2
    again = start()
    draw(again, 1000)
    assert again.quit() == 0
    assert len(ids(untitled(d))) == 3


def named(d, start):
    """Ctrl+S in the untitled drawing asks for a name; the next untitled one is empty again."""
    s = start()
    draw(s)
    d.choose(d.home / "named")
    s.path = d.home / "named.excalidraw"
    assert len(s.save()) == 1
    d.wait_for(lambda: d.title() == "named.excalidraw - Cutboard", "title of the named drawing")
    assert s.quit() == 0
    second = start()
    assert d.title() == "Untitled - Cutboard"
    assert second.quit() == 0
    assert not untitled(d).exists() or ids(untitled(d)) == []


def closing(d, start):
    """Cancel, don't save and save, when there is unsaved work, which the menu button has a dot for."""
    path = write(d.home / "work here/plan.excalidraw", box("a"))
    s = start(path)
    s.path = path
    has_dot = lambda: d.pixel(45, 23) == (105, 101, 219)
    d.wait_for(lambda: d.pixel(30, 23) != (255, 255, 255), "menu button")
    assert not has_dot()
    draw(s)
    d.wait_for(has_dot, "dot for unsaved work")
    d.wait_for(lambda: d.title() == "plan.excalidraw (unsaved) - Cutboard", "unsaved title")
    close(d)
    s.wait_for_question()
    s.shot("unsaved")
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert s.program.poll() is None
    close(d)
    s.wait_for_question()
    s.hands.key("Enter")
    assert s.program.wait(10) == 0
    assert len(ids(path)) == 2
    s = start(path)
    draw(s, 800)
    close(d)
    s.wait_for_question()
    s.hands.key("shift+Tab")
    s.hands.key("Enter")
    assert s.program.wait(10) == 0
    assert len(ids(path)) == 2
    s = start(path)
    assert d.title() == "plan.excalidraw - Cutboard", "what was thrown away came back"
    assert s.quit() == 0


def recovers(d, start):
    """What was not saved when the program died is there again, and the file is as it was."""
    path = write(d.home / "crash.excalidraw", box("a"))
    before = path.read_bytes()
    s = start(path)
    draw(s)
    copies = d.home / "state/cutboard/recovery"
    d.wait_for(lambda: any(copies.glob("*.json")), "copy of the unsaved work")
    s.program.kill()
    s.program.wait(5)
    assert path.read_bytes() == before
    s = start(path)
    s.path = path
    s.shot("recovered")
    assert d.title() == "crash.excalidraw (unsaved) - Cutboard", d.title()
    assert len(s.save()) == 2


def undone(d, start):
    """What was undone before closing doesn't come back."""
    path = write(d.home / "undone.excalidraw", box("a"))
    before = path.read_bytes()
    s = start(path)
    draw(s)
    copies = d.home / "state/cutboard/recovery"
    d.wait_for(lambda: any(copies.glob("*.json")), "copy of the unsaved work")
    s.hands.key("ctrl+z")  # selects it again
    s.hands.key("ctrl+z")
    d.wait_for(lambda: d.title() == "undone.excalidraw - Cutboard", "title without unsaved work")
    assert s.quit() == 0
    assert path.read_bytes() == before
    s = start(path)
    assert d.title() == "undone.excalidraw - Cutboard", "what was undone came back"
    assert s.quit() == 0


def quits_while_saving(d, start):
    """Closing right after Ctrl+S still writes all of a large drawing."""
    path = write(d.home / "large.excalidraw", *(box(f"b{i}", i % 100 * 250, i // 100 * 150) for i in range(10_000)))
    s = start(path)
    s.hands.key("shift+1")
    draw(s)
    d.wait_for(lambda: "(unsaved)" in d.title(), "unsaved title")
    s.hands.key("ctrl+s")
    assert s.quit() == 0
    assert len(ids(path)) == 10_001


def ended_by_system(d, start):
    path = write(d.home / "logout.excalidraw", box("a"))
    s = start(path)
    draw(s)
    s.program.send_signal(signal.SIGTERM)
    assert s.program.wait(5) == 0
    assert ids(path) == ["a"]
    s = start(path)
    assert d.title() == "logout.excalidraw (unsaved) - Cutboard", d.title()


def conflict(d, start):
    """Another program writes the file while there is unsaved work here: neither is lost without asking."""
    path = write(d.home / "shared.excalidraw", box("a"))
    original = path.read_bytes()
    s = start(path)
    s.path = path
    draw(s)
    s.save()
    draw(s, x=750)
    time.sleep(1.1)
    write(path, box("theirs"), box("other", 300))
    external = path.read_bytes()
    s.hands.key("ctrl+s")
    s.wait_for_question()
    s.shot("file-changed")
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert ids(path) == ["theirs", "other"]
    assert "(unsaved)" in d.title()
    s.hands.key("ctrl+s")
    s.wait_for_question()
    s.hands.key("Tab")
    s.hands.key("Enter")
    d.wait_for(lambda: len(ids(path)) == 3 and "a" in ids(path), "our drawing in the file")
    kept = [p.read_bytes() for p in (d.home / "state").rglob("*.excalidraw")]
    assert original in kept and external in kept, "missing original or outside edit"


def changed_outside(d, start):
    """Without unsaved work the window shows what another program wrote, once it is used again."""
    path = write(d.home / "shared.excalidraw", box("a"))
    s = start(path)
    s.path = path
    d.start(sys.executable, Path(__file__).with_name("drag_source.py"), "text", "nothing")
    d.wait_for(lambda: len(d.windows()) == 2, "other window")
    time.sleep(1.1)
    write(path, box("theirs"), box("other", 300))
    close(d, "source")
    d.wait_for(lambda: d.look().ink(990, 440, 30, 120), "box that the other program added")
    draw(s)
    assert len(s.save()) == 3


def two_windows(d, start):
    """Each file has a window; a second start with the same file brings its window to the front."""
    a, b = write(d.home / "a.excalidraw", box("a")), write(d.home / "b.excalidraw", box("b"))
    one = start(a)
    two = start(b)
    d.wait_for(lambda: len(d.windows()) == 2, "two windows")
    focused = lambda: next((w["name"] for w in d.windows() if w["focused"]), "")
    assert focused().startswith("b."), focused()
    done = d.run(one.program.args[0], a)
    assert done.returncode == 0, done
    time.sleep(0.3)
    assert len(d.windows()) == 2
    # Sway has a window ask for attention instead of giving it the focus when nobody clicked.
    assert focused().startswith("a.") or any(w["urgent"] for w in d.windows() if w["name"].startswith("a.")), d.windows()
    assert one.program.poll() is None and two.program.poll() is None


def opens_other(d, start):
    """Ctrl+O in a window with unsaved work: cancel keeps it, and going on replaces it."""
    a, b = write(d.home / "a.excalidraw", box("a")), write(d.home / "b.excalidraw", box("b"))
    s = start(a)
    draw(s)
    d.choose(b)
    s.hands.key("ctrl+o")
    s.wait_for_question()
    s.shot("open-over-unsaved")
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert d.title() == "a.excalidraw (unsaved) - Cutboard", d.title()
    s.hands.key("ctrl+o")
    s.wait_for_question()
    s.hands.click(1108, 424)
    d.wait_for(lambda: d.title() == "b.excalidraw - Cutboard", "the other drawing")
    assert ids(a) == ["a"]


def commands(d, start):
    """Commands of a script reach the window and its unsaved drawing, as steps to undo."""
    path = write(d.home / "agent.excalidraw", box("a"))
    s = start(path)
    s.path = path
    program = s.program.args[0]
    draw(s)
    seen = json.loads(cli(d, program, "--file", path, "--json", "scene"))
    assert len(seen["elements"]) == 2, seen
    cli(d, program, "--file", path, "text", '{"text":"From a script","x":120,"y":140}')
    time.sleep(0.3)
    s.shot("command")
    s.hands.key("ctrl+z")
    assert len(s.save()) == 2
    s.hands.key("ctrl+shift+z")
    assert sorted(e["type"] for e in s.save()) == ["rectangle", "rectangle", "text"]
    page = mcp("create_elements", {"elements": [{"type": "ellipse", "x": 400, "y": 100, "width": 90, "height": 90}]})
    done = d.run(program, "--file", path, "mcp", input=page)
    assert done.returncode == 0 and '"isError":true' not in done.stdout, (done.stdout, done.stderr)
    assert "ellipse" in [e["type"] for e in s.save()]


def pipelined_commands(d, start):
    """A request queued as earlier replies leave must finish even when the window is idle."""
    path = write(d.home / "pipeline.excalidraw", box("a"))
    channel = d.home / "ipc"
    channel.mkdir(mode=0o700)
    door = channel / "cutboard.sock"
    start("--socket", door, path)
    time.sleep(0.5)  # Let the last startup frame finish before the window waits for input.
    # The server reads ahead by 64 requests. Parsing a longer filter gives the window time to drain them.
    batch = [dict(id=i, method="ping") for i in range(64)]
    batch.append(dict(id=64, method="get_scene", params={"ids": ["a"] * 16000}))
    lines = "".join(json.dumps(request) + "\n" for request in batch).encode()
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(5)
        client.connect(str(door))
        with client.makefile("r") as replies:
            for _ in range(32):
                client.sendall(lines)
                answers = [json.loads(replies.readline()) for _ in batch]
                assert [reply["id"] for reply in answers] == list(range(len(batch)))
                assert [e["id"] for e in answers[-1]["result"]["elements"]] == ["a"]


def fullscreen(d, start):
    """Setting the same mode twice leaves the window in that mode."""
    path = write(d.home / "screen.excalidraw", box("a"))
    s = start(path)

    def call(name, **params):
        return json.loads(cli(d, s.program.args[0], "--file", path, "--json", name, json.dumps(params)))

    def in_fullscreen():
        return next(w for w in d.windows() if w["pid"] == s.program.pid)["fullscreen_mode"] != 0

    assert not in_fullscreen()
    for on in [False, True, True, False]:
        assert call("set_interface", fullscreen=on)["interface"]["fullscreen"] is on
        d.wait_for(lambda: in_fullscreen() is on, f"fullscreen={on}")
        assert call("get_state")["ui"]["fullscreen"] is on


def agent_without_variables(d, start):
    """An MCP server that got only HOME and PATH, as many clients start them, works in the window and not beside it."""
    path = write(d.home / "agent.excalidraw", box("a"))
    s = start(path)
    draw(s)
    told = [f"{name}={d.env[name]}" for name in ("HOME", "PATH", "LD_LIBRARY_PATH") if name in d.env]
    done = d.run("env", "-i", *told, s.program.args[0], "--file", path, "mcp", input=mcp("get_scene", {}))
    assert done.returncode == 0, done
    seen = json.loads(done.stdout.splitlines()[-1])["result"]["structuredContent"]["elements"]
    assert len(seen) == 2, seen


def centred(d, start):
    """A drawing opens in the middle of the window, whatever size that gets once it is on the screen. Until somebody
    touches it, it stays there."""
    path = write(d.home / "far away.excalidraw", box("a", 3000, 2000))
    for _ in range(3):
        s = start(path)
        state = json.loads(cli(d, s.program.args[0], "--file", path, "--json", "state"))["ui"]
        middle = (3100 + state["scrollX"], 2050 + state["scrollY"])
        assert middle == (800, 500), middle
        assert s.quit() == 0
    s = start(path)
    d.run("swaymsg", "[title=far] floating enable, resize set 1100 700, move position 100 100")

    def middle():
        ui = json.loads(cli(d, s.program.args[0], "--file", path, "--json", "state"))["ui"]
        return 3100 + ui["scrollX"], 2050 + ui["scrollY"]

    d.wait_for(lambda: middle() == (550, 350), "drawing in the middle of the smaller window")


def links(d, start):
    path = write(d.home / "with a space.excalidraw", box("here", 5000, 5000), box("not here"))
    s = start("file://" + quote(str(path)))
    assert d.title() == "with a space.excalidraw - Cutboard", d.title()
    assert s.quit() == 0


def settings(d, start):
    """The size of the window, the theme and the styles are the same the next time."""
    s = start(write(d.home / "one.excalidraw"))
    d.run("swaymsg", "[title=Cutboard] floating enable, resize set 1100 700, move position 100 100")
    time.sleep(0.4)
    s.hands.move(600, 500)
    s.hands.key("shift+alt+d")
    s.hands.key("q")
    time.sleep(0.3)
    s.shot("dark")
    assert s.quit() == 0
    kept = json.loads((d.home / "config/cutboard/settings.json").read_text())
    assert (kept["windowWidth"], kept["windowHeight"]) == (1100, 700), kept
    assert kept["themeChoice"] == "dark" and kept["currentItemStrokeColor"], kept
    s = start(write(d.home / "two.excalidraw"))
    picture = s.shot("dark-again")
    assert max(picture.pixel(800, 700)) < 60, picture.pixel(800, 700)


def old_drawings(d, start):
    """The drawing and the settings of the Cutboard before this one are copied, and their files stay as they were."""
    old = d.home / "data/cutboard-native"
    write(old / "Untitled.excalidraw", box("old", 100, 100))
    (old / "preferences").mkdir()
    (old / "preferences/app-state.json").write_text('{"version":1,"appState":{"theme":"dark","currentItemStrokeColor":"#e03131"}}')
    (old / "library").mkdir()
    (old / "library/library.excalidrawlib").write_text('{"type":"excalidrawlib","version":2,"source":"x","libraryItems":[{"id":"i","status":"unpublished","created":1,"elements":[' + json.dumps(box("item")) + "]}]}")
    before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in old.rglob("*") if p.is_file()}
    s = start()
    draw(s, 900)
    time.sleep(0.5)
    s.shot("old-drawing")
    assert s.quit() == 0
    assert {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in old.rglob("*") if p.is_file()} == before
    [first, second] = json.loads(untitled(d).read_text())["elements"]
    assert first["id"] == "old" and second["strokeColor"] == "#e03131", (first["id"], second["strokeColor"])


def old_unsaved_work(d, start):
    """What the Cutboard before this one kept of a drawing that wasn't saved comes back, and its copy stays as it was."""
    path = write(d.home / "plan.excalidraw", box("saved"))
    name = lambda data: hashlib.sha256(data).hexdigest()
    journal = d.home / "state/cutboard-native/recovery" / f"{name(str(path).encode())}.json"
    journal.parent.mkdir(parents=True)
    document = json.loads(path.read_text())
    document["elements"].append(box("unsaved", 300))
    disk = name(path.read_bytes())
    journal.write_text(json.dumps({"version": 1, "filePath": str(path), "diskHash": disk, "savedHash": disk, "document": document, "updatedAt": 1}))
    before = journal.read_bytes()
    s = start(path)
    s.path = path
    d.wait_for(lambda: d.title() == "plan.excalidraw (unsaved) - Cutboard", "unsaved work of the old version")
    s.shot("old-unsaved-work")
    assert ids(path) == ["saved"]
    assert [e["id"] for e in s.save()] == ["saved", "unsaved"]
    assert journal.read_bytes() == before
    assert s.quit() == 0
    # It was brought over once: saving is not undone by the next start.
    s = start(path)
    assert d.title() == "plan.excalidraw - Cutboard", d.title()
    assert s.quit() == 0


def no_permission(d, start):
    """A file that can't be written: says so, keeps the work, and the file."""
    path = write(d.home / "locked/plan.excalidraw", box("a"))
    s = start(path)
    draw(s)
    path.parent.chmod(0o500)
    path.chmod(0o400)
    s.hands.key("ctrl+s")
    time.sleep(0.6)
    s.shot("no-permission")
    assert "(unsaved)" in d.title(), d.title()
    path.parent.chmod(0o700)
    assert ids(path) == ["a"]


def slow_file(d, start):
    """A file that is long in coming, as from another computer, holds nothing up, and the window says that it loads."""
    s = start(write(d.home / "one.excalidraw", box("only")))
    path = d.home / "slow.excalidraw"
    os.mkfifo(path)
    drop(s, "uris", path)
    with path.open("wb") as pipe:
        s.wait_for_question(False)
        d.wait_for(lambda: d.look().ink(760, 460, 80, 80), "sign of loading")
        s.shot("loading")
        whole = write(d.home / "whole.excalidraw", box("slow", 100, 100))
        pipe.write(whole.read_bytes())
        whole.replace(path)
    d.wait_for(lambda: d.title() == "slow.excalidraw - Cutboard", "slow drawing")
    s.shot("loaded")


def unreadable(d, start):
    """After an error at startup, the untitled drawing still saves itself."""
    write(untitled(d), box("previous"))
    path = d.home / "broken.excalidraw"
    path.write_text("{ this is no drawing")
    s = start(path)
    s.wait_for_question()
    s.shot("unreadable")
    s.hands.key("Escape")
    s.wait_for_question(False)
    draw(s)
    d.wait_for(lambda: len(ids(untitled(d))) == 2, "new work in Untitled", seconds=8)
    s.program.kill()
    s.program.wait(5)
    again = start()
    scene = json.loads(cli(d, again.program.args[0], "--no-start", "--json", "scene"))
    assert [x["id"] for x in scene["elements"]] == ids(untitled(d))
    assert "previous" in ids(untitled(d))
    assert path.read_text() == "{ this is no drawing"


def picture_with_scene(d, start):
    """Saving a drawing that came out of a picture must not replace the picture."""
    drawing = write(d.home / "scene.excalidraw", box("a")).read_bytes()
    path = d.home / "scene.png"
    path.write_bytes(png(20, 20, (255, 0, 0), {"application/vnd.excalidraw+json": drawing}))
    before = path.read_bytes()
    s = start(path)
    draw(s)
    on_picture = (s.program.args[0], "--no-start", "--json", "--file", path)
    link = d.home / "copy.png"
    link.symlink_to(path)
    exporting = d.run(*on_picture, "export", json.dumps({"format": "png", "path": str(link)}))
    assert exporting.returncode and "FILE_CONFLICT" in exporting.stderr, exporting
    assert path.read_bytes() == before
    cli(d, *on_picture, "discard_changes")
    assert [e["id"] for e in json.loads(cli(d, *on_picture, "scene"))["elements"]] == ["a"]
    draw(s)
    s.shot("picture-with-scene")
    s.path = d.home / "from picture.excalidraw"
    d.choose(s.path)
    assert len(s.save()) == 2
    assert path.read_bytes() == before


def library(d, start):
    """A library file that is opened adds to the library, which all drawings share and which stays."""
    path = d.home / "shapes.excalidrawlib"
    item = {"id": "i", "status": "published", "created": 1, "elements": [box("item")]}
    path.write_text(json.dumps({"type": "excalidrawlib", "version": 2, "source": "x", "libraryItems": [item]}))
    s = start(write(d.home / "one.excalidraw"))
    drop(s, "uris", path)
    s.shot("library-asks")
    s.hands.key("Enter")
    kept = d.home / "data/cutboard/library.excalidrawlib"
    d.wait_for(lambda: kept.exists() and len(json.loads(kept.read_text())["libraryItems"]) == 1, "item in the library")


def library_link(d, start):
    """A link of the libraries website goes to the open window. One that names another website is refused, unfetched."""
    s = start(write(d.home / "one.excalidraw", box("only")))
    cli(d, s.program.args[0], "cutboard-native://library#addLibrary=https%3A%2F%2Fexample.com%2Fa.excalidrawlib&token=t")
    s.wait_for_question()
    s.shot("library-link-refused")
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert not (d.home / "data/cutboard/library.excalidrawlib").exists()


def main():
    steps = Steps(__doc__)
    for name, do in [
        ("fullscreen", fullscreen),
        ("pipelined commands", pipelined_commands),
        ("untitled keeps itself", keeps_itself), ("naming the untitled one", named), ("closing", closing), ("recovers", recovers), ("undone", undone),
        ("quits while saving", quits_while_saving), ("ended by the system", ended_by_system), ("conflict", conflict), ("changed outside", changed_outside), ("two windows", two_windows),
        ("opens another", opens_other), ("commands", commands), ("agent without variables", agent_without_variables), ("centred", centred), ("links", links), ("settings", settings), ("old drawings", old_drawings), ("unsaved work of the old version", old_unsaved_work),
        ("no permission", no_permission), ("slow file", slow_file), ("unreadable", unreadable), ("picture with a scene", picture_with_scene), ("library", library), ("link of a library", library_link),
    ]:
        steps.run(name, do)
    steps.end()


if __name__ == "__main__":
    main()
