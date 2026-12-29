#!/usr/bin/env python3
"""An agent uses the web pages of a drawing through the command line and the MCP server, while a person has it open.
The page is a generated one, so no step needs a network. Linux only."""

import base64
import json
import re
import struct
import subprocess
import threading
import time
from pathlib import Path

from program import Steps, near

PAGE = """<!doctype html><title>Test page</title>
<style>body{margin:0;font:16px sans-serif;height:1500px;background:#fff}#s,.at{position:absolute;box-sizing:border-box}</style>
<p class=at style="left:20px;top:0">Some words</p>
<input class=at id=name aria-label=Name style="left:20px;top:50px;width:200px;height:30px">
<button class=at id=press style="left:240px;top:50px;width:100px;height:30px">Press</button>
<select class=at id=pick aria-label=Pick style="left:360px;top:50px;width:100px;height:30px"><option>One<option disabled>Two<option>Three</select>
<input class=at id=color type=color aria-label=Colour value=#112233 style="left:20px;top:100px;width:60px;height:30px">
<input class=at id=files type=file multiple aria-label=Files style="left:100px;top:100px;width:220px;height:30px">
<a class=at id=link href="https://example.com/away" target=_blank style="left:360px;top:100px">Away</a>
<a class=at id=save download="notes 1%.txt" style="left:420px;top:100px">Save</a>
<div class=at id=drag style="left:20px;top:150px;width:300px;height:60px;background:#d0ebff"></div>
<button class=at id=ask style="left:340px;top:150px">Alert</button>
<button class=at id=away style="left:400px;top:150px">Hang</button>
<pre class=at id=log style="left:20px;top:220px"></pre>
<script>
const $ = id => document.getElementById(id), say = (...words) => { $('log').textContent += words.join(' ') + '\\n' }
$('press').onclick = e => say('press', e.isTrusted, e.detail, e.shiftKey)
$('press').ondblclick = () => say('double')
$('name').oninput = () => say('name', $('name').value)
$('name').onkeydown = e => { if (e.key === 'Enter') say('enter', e.code) }
$('pick').onchange = () => say('pick', $('pick').value)
$('color').onchange = () => say('color', $('color').value)
$('files').onchange = async () => { for (const f of $('files').files) say('file', f.name, await f.text()) }
$('save').href = URL.createObjectURL(new Blob(['saved words']))
$('drag').onpointerdown = e => say('down', e.offsetX, e.offsetY)
$('drag').onpointermove = e => { if (e.buttons) say('move', e.offsetX) }
$('drag').onpointerup = e => say('up', e.offsetX)
$('ask').onclick = () => { alert('hello'); say('alert', confirm('sure?'), prompt('name?')) }
$('away').onclick = () => { for (;;); }
onscroll = () => { document.title = 'at ' + scrollY }
onblur = () => say('blur')
</script></body>"""


def iframe(name, html, x=300, y=200, width=600, height=400, **more):
    return {"type": "iframe", "id": name, "x": x, "y": y, "width": width, "height": height, "angle": 0, "strokeColor": "transparent", "backgroundColor": "transparent",
            "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid", "roughness": 0, "opacity": 100, "seed": 1, "version": 1, "versionNonce": 1, "groupIds": [], "frameId": None,
            "roundness": None, "boundElements": [], "updated": 1, "link": None, "locked": False, "isDeleted": False, "customData": {"generationData": {"status": "done", "html": html}}} | more


class Agent:
    """The program's command line, on the drawing that is open."""

    def __init__(self, session, page="page"):
        self.desktop, self.page, self.file = session.desktop, page, session.path
        self.program = session.program.args[0]

    def try_to(self, command, **params):
        done = self.desktop.run(self.program, "--json", "--file", self.file, command, json.dumps(params))
        return done.returncode, done.stdout, done.stderr

    def ask(self, command, **params):
        code, out, error = self.try_to(command, **params)
        assert code == 0, (command, params, error or out)
        return json.loads(out)

    def refused(self, command, **params):
        code, out, error = self.try_to(command, **params)
        assert code != 0, (command, params, out)
        return re.search(r"[A-Z]+(_[A-Z]+)+", error + out)[0]

    def use(self, operation, **given):
        return self.ask("embed_browser", id=self.page, operation=operation, input=given)

    def see(self):
        page = self.use("inspect")
        page["at"] = {control["label"]: control for control in page["controls"]}
        return page

    def click(self, label, **more):
        control = self.see()["at"][label]
        return self.use("pointer", x=control["x"], y=control["y"], **more)

    def log(self):
        return self.see()["text"].split("\n")


def with_page(do, *more, name="agent", html=PAGE, **where):
    def step(desktop, start):
        file = desktop.home / f"{name}.excalidraw"
        file.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": [iframe("page", html, **where), *more], "appState": {}, "files": {}}))
        s = start(file)
        s.path = file
        do(s, Agent(s))

    return step


def using(s, agent):
    """Everything an agent can do with a page, which is as real for the page as a person's input. None of it is in the drawing."""
    home, before = s.desktop.home, s.path.read_text()
    page = agent.see()
    assert (page["title"], page["width"], page["height"]) == ("Test page", 596, 400), page
    assert page["at"]["Pick"]["options"] == ["One", "Two", "Three"] and "Some words" in page["text"], page
    agent.click("Name")
    agent.use("ime", action="preedit", text="ni", cursor=2)
    agent.use("ime", action="commit", text="héllo 日本")
    for key in ("Enter", "A", "Backspace"):
        agent.use("key", key=key)
    agent.click("Press")
    agent.click("Press", clickCount=2, shift=True)
    asked = agent.click("Pick")["asks"]
    assert asked == {"kind": "menu", "options": [{"index": 0, "label": "One"}, {"index": 2, "label": "Three"}]}, asked
    assert agent.refused("embed_browser", id="page", operation="choose", input={"index": 1}) == "INVALID_PARAMS"
    agent.use("choose", index=2)
    assert agent.click("Colour")["asks"] == {"kind": "color", "color": "#112233"}
    agent.use("choose", color="#aabbcc")
    for name in ("a 5%.txt", "b.txt"):
        (home / name).write_text(f"words in {name}")
    assert agent.click("Files")["asks"] == {"kind": "files", "many": True, "types": []}
    agent.use("choose", paths=[str(home / "a 5%.txt"), str(home / "b.txt")])
    # Generated documents cannot open a new window or start a download.
    assert "links" not in agent.click("Away")
    assert "asks" not in agent.click("Save")
    assert not {"links", "asks"} & agent.see().keys()
    agent.click("Alert")
    for phase, x in (("down", 50), ("move", 110), ("up", 140)):
        agent.use("pointer", phase=phase, x=x, y=170)
    said = [line for line in agent.log() if line and line != "blur"]
    start = next(i for i, line in enumerate(said) if line.startswith("Some words") or line.startswith("name"))
    want = ["name héllo 日本", "enter Enter", "name héllo 日本A", "name héllo 日本", "press true 1 false", "press true 1 true", "press true 2 true", "double", "pick Three", "color #aabbcc",
            "file a 5%.txt words in a 5%.txt", "file b.txt words in b.txt", "alert false", "down 30 20", "move 90", "move 120", "up 120"]
    got = [line.strip() for line in "\n".join(said[start:]).split("name", 1)[1].split("\n")]
    # The composition's own events come first.
    text = "\n".join(got)
    assert text[text.index("héllo") :] == "\n".join(want)[5:], text
    picture = agent.use("screenshot")
    data = base64.b64decode(picture["data"])
    assert struct.unpack(">II", data[16:24]) == (596, 400) == (picture["width"], picture["height"])
    (s.shots / "page-by-agent.png").write_bytes(data)
    s.shot("page-in-window")
    assert s.path.read_text() == before and "unsaved" not in s.desktop.title()
    assert agent.refused("embed_browser", id="page", operation="pointer", input={"x": 700, "y": 10}) == "INVALID_PARAMS"
    assert agent.refused("embed_browser", id="nothing", operation="inspect") == "NOT_FOUND"


def beside_a_person(s, agent):
    """The person writes and draws while an agent uses a page: each gets their own keys and buttons."""
    h = s.hands
    agent.click("Name")
    h.key("t")
    h.click(150, 850)
    time.sleep(0.2)
    h.type("by ")
    agent.use("ime", action="commit", text="agent")
    h.type("hand")
    agent.use("key", key="Tab")
    agent.click("Press")
    s.shot("writing-beside")
    h.type("!")
    h.key("Escape")
    h.key("r")
    h.move(1200, 750)
    h.button(True)
    h.glide(1300, 800)
    agent.click("Press")
    h.glide(1400, 850)
    h.button(False)
    time.sleep(0.3)
    drawn = {e["type"]: e for e in s.save()}
    assert drawn["text"]["text"] == "by hand!", drawn["text"]
    assert near((drawn["rectangle"]["width"], drawn["rectangle"]["height"]), (200, 100)), drawn["rectangle"]
    page = agent.see()
    assert page["at"]["Name"]["value"] == "agent" and page["text"].count("press true 1 false") == 2, page
    h.key("ctrl+z")
    h.key("ctrl+z")
    assert [e["type"] for e in s.save()] == ["iframe"]


def anywhere(s, agent):
    """Out of view, tiny, huge and turned pages get their input at the same places, and the person's view stays."""
    for where in ({"zoom": 1, "scrollX": -5000, "scrollY": 0}, {"zoom": 0.1, "scrollX": 3000, "scrollY": 3000}, {"zoom": 4, "scrollX": -400, "scrollY": -300}):
        agent.ask("set_viewport", **where)
        view = agent.ask("get_state")["ui"]
        page = agent.see()
        assert (page["width"], page["height"]) == (596, 400), page
        agent.use("pointer", x=50, y=170)
        said = agent.log()
        assert [line for line in said if "down" in line][-1].endswith("down 30 20"), (where, said)
        picture = agent.use("screenshot")
        assert (picture["width"], picture["height"]) == (596, 400)
        (s.shots / f"page-at-{where['zoom']}.png").write_bytes(base64.b64decode(picture["data"]))
        s.shot(f"view-at-{where['zoom']}")
        assert agent.ask("get_state")["ui"] == view


def page_processes(s):
    found = subprocess.run(["pgrep", "-f", "WebKitWebProcess"], capture_output=True, text=True).stdout.split()
    environment = lambda pid: Path(f"/proc/{pid}/environ")
    return [pid for pid in found if environment(pid).exists() and str(s.desktop.home) in environment(pid).read_text(errors="replace")]


def broken_pages(s, agent):
    """A page that hangs holds up neither the window nor other calls, and restart brings it back, also after a crash."""
    h = s.hands
    hang = threading.Thread(target=lambda: agent.try_to("embed_browser", id="page", operation="pointer", input={"x": 426, "y": 163}))
    hang.start()
    time.sleep(1)
    begin = time.monotonic()
    agent.ask("get_scene")
    h.key("r")
    h.drag((1200, 750), (1300, 800))
    s.desktop.wait_for(lambda: len(agent.ask("get_scene")["elements"]) == 2, "rectangle beside a page that hangs")
    assert time.monotonic() - begin < 2
    agent.use("restart")
    hang.join()
    assert agent.see()["title"] == "Test page"
    s.desktop.wait_for(lambda: len(page_processes(s)) == 1, "end of the process of the page that hung")
    subprocess.run(["kill", "-KILL", *page_processes(s)], check=True)
    time.sleep(1)
    assert agent.refused("embed_browser", id="page", operation="inspect") == "PAGE_CRASHED"
    agent.use("restart")
    assert agent.see()["title"] == "Test page"


def fullscreen(s, agent):
    """The page fills the window; keys the person presses meanwhile don't change the drawing under it."""
    assert agent.use("fullscreen", enabled=True)["fullscreen"] is True
    page = agent.see()
    assert (page["width"], page["height"]) == (1600, 1000), page
    agent.click("Press")
    s.shot("page-fullscreen")
    s.hands.key("ctrl+a")
    s.hands.key("Delete")
    s.hands.key("Escape")
    s.desktop.wait_for(lambda: agent.see()["width"] == 596, "page back in the drawing")
    assert "press true 1 false" in "\n".join(agent.log())
    agent.use("fullscreen", enabled=True)
    assert agent.use("fullscreen", enabled=False)["fullscreen"] is False
    assert len(agent.ask("get_scene")["elements"]) == 1


def handed_over(s, agent):
    """After `set_active_embed` the page takes the person's mouse. What the person opens there is theirs to answer."""
    h, d = s.hands, s.desktop
    agent.see()
    assert agent.ask("set_active_embed", id="page")["activeEmbedId"] == "page"
    time.sleep(0.5)
    left, top = 502, 300
    h.click(left + 120, top + 65)
    time.sleep(0.2)
    h.type("person")
    d.wait_for(lambda: agent.see()["at"]["Name"].get("value") == "person", "text of the person in the page")
    (d.home / "mine.txt").write_text("my words")
    d.choose(d.home / "mine.txt")
    h.click(left + 150, top + 112)
    d.wait_for(lambda: "file mine.txt my words" in "\n".join(agent.log()), "file of the person in the page")
    agent.ask("set_active_embed", id=None)
    assert agent.ask("get_embeds")["activeEmbedId"] is None


def over_mcp(s, agent):
    """The tools are listed, and a screenshot is a picture."""
    lines = [
        {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}},
        {"id": 2, "method": "tools/list"},
        {"id": 3, "method": "tools/call", "params": {"name": "embed_browser", "arguments": {"id": "page", "operation": "screenshot"}}},
        {"id": 4, "method": "tools/call", "params": {"name": "embed_browser", "arguments": {"id": "page", "operation": "pointer", "input": {"x": "left"}}}},
        {"id": 5, "method": "tools/call", "params": {"name": "browser_audio", "arguments": {"muted": True}}},
    ]
    done = s.desktop.run(agent.program, "--file", agent.file, "mcp", input="".join(json.dumps({"jsonrpc": "2.0"} | line) + "\n" for line in lines))
    answers = {a["id"]: a["result"] for a in map(json.loads, done.stdout.splitlines())}
    names = [tool["name"] for tool in answers[2]["tools"]]
    assert {"embed_browser", "set_active_embed", "browser_audio"} <= set(names) and "browser_popup" not in names
    picture = answers[3]["content"][0]
    assert picture["type"] == "image" and base64.b64decode(picture["data"]).startswith(b"\x89PNG")
    assert answers[3]["structuredContent"] | {"revision": 0} == {"format": "png", "width": 596, "height": 400, "mimeType": "image/png", "revision": 0}, answers[3]["structuredContent"]
    assert answers[4]["isError"] and "input.x must be a number" in answers[4]["content"][0]["text"], answers[4]
    assert answers[5]["structuredContent"]["muted"] is True


def generating(s, agent):
    """An agent writes a page for a magic frame. The window shows it while it is being written."""
    rpc = subprocess.Popen([str(agent.program), "--file", str(agent.file), "rpc"], env=s.desktop.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def ask(method, **params):
        rpc.stdin.write(json.dumps({"id": 1, "method": method, "params": params}) + "\n")
        rpc.stdin.flush()
        answer = json.loads(rpc.stdout.readline())
        assert "result" in answer, answer
        return answer["result"]

    s.hands.key("r")
    s.hands.drag((400, 700), (600, 820))
    time.sleep(0.3)
    job = ask("select_magicframe_tool")
    agent.page = job["iframe"]["id"]
    time.sleep(0.5)
    s.shot("generation-begun")
    start = "<!DOCTYPE html><html><head><title>Made</title></head><body style='background:#ffe066'><h1>First part</h1>"
    ask("generation_partial", jobId=job["jobId"], html=start)
    s.desktop.wait_for(lambda: "First part" in agent.see()["text"], "first part of the page")
    ask("generation_partial", jobId=job["jobId"], html=start + "<p>Second part</p>")
    s.desktop.wait_for(lambda: "Second part" in agent.see()["text"], "second part of the page")
    s.shot("generation-partial")
    assert agent.refused("embed_browser", id=agent.page, operation="pointer", input={"x": 10, "y": 10}) == "NOT_INTERACTIVE"
    whole = start + "<button onclick='this.textContent=\"Pressed\"'>Run</button></body></html>"
    ask("generation_finish", jobId=job["jobId"], result={"status": "done", "html": whole})
    s.desktop.wait_for(lambda: "Run" in agent.see()["at"], "finished page")
    agent.click("Run")
    assert "Pressed" in agent.see()["at"]
    s.shot("generation-done")
    s.save()
    made = next(e for e in s.read() if e["id"] == agent.page)
    assert made["customData"]["generationData"] == {"status": "done", "html": whole}
    job = ask("generation_begin", frameId=job["frame"]["id"])
    agent.page = job["iframe"]["id"]
    message = "Missing <b>project</b> & settings"
    ask("generation_finish", jobId=job["jobId"], result={"status": "error", "message": message})
    s.desktop.wait_for(lambda: message in agent.see()["text"], "plain text over a failed page")
    assert agent.refused("embed_browser", id=agent.page, operation="fullscreen", input={"enabled": True}) == "FULLSCREEN_REFUSED"
    s.shot("generation-error")
    # The person asks for one with the button beside the frame, and an agent takes the job.
    agent.ask("delete_elements", ids=[made["id"], agent.page])
    s.hands.click(370, 636)
    time.sleep(0.4)
    s.shot("generation-button")
    s.hands.click(683, 673)
    s.desktop.wait_for(lambda: ask("get_generations")["jobs"], "job of the person")
    [job] = ask("get_generations")["jobs"]
    assert not job["owned"], job
    agent.page = job["iframeId"]
    ask("generation_claim", jobId=job["jobId"])
    ask("generation_partial", jobId=job["jobId"], html=start)
    s.desktop.wait_for(lambda: "First part" in agent.see()["text"], "page the person asked for")
    s.shot("generation-stop")
    s.hands.click(1013, 673)
    s.desktop.wait_for(lambda: not ask("get_generations")["jobs"], "stop of the person")
    assert "interrupted" in agent.see()["text"]
    # What is sent while the page is still opening isn't lost.
    for wait in range(8):
        job = ask("generation_begin", frameId=job["frameId"]) | {"frameId": job["frameId"]}
        agent.page = job["iframe"]["id"]
        time.sleep(wait * 0.03)
        ask("generation_partial", jobId=job["jobId"], html=start)
        s.desktop.wait_for(lambda: "First part" in agent.see()["text"], f"text sent {wait * 30} ms after the start", seconds=5)
        ask("generation_cancel", jobId=job["jobId"])
        agent.ask("delete_elements", ids=[agent.page])
    rpc.stdin.close()
    rpc.wait(10)


def switch_drawings(desktop, start):
    """Equal IDs and version numbers in two files must not carry a live page across drawings."""
    def write(path, name):
        element = iframe("page", f"<!doctype html><title>{name}</title><h1>{name}</h1>", index="a0")
        path.write_text(json.dumps({"type": "excalidraw", "version": 2, "elements": [element], "appState": {}, "files": {}}))

    first, second = desktop.home / "first.excalidraw", desktop.home / "second.excalidraw"
    write(first, "First")
    write(second, "Second")
    s = start(first)
    s.path = first
    assert Agent(s).see()["title"] == "First"
    desktop.choose(second)
    s.hands.key("ctrl+o")
    desktop.wait_for(lambda: desktop.title() == "second.excalidraw - Cutboard", "the second drawing")
    s.path = second
    agent = Agent(s)
    assert agent.see()["title"] == "Second"
    write(second, "Reloaded")
    agent.ask("discard_changes")
    assert agent.see()["title"] == "Reloaded"


def without_a_window(desktop, start):
    file = desktop.home / "alone.excalidraw"
    file.write_text(json.dumps({"type": "excalidraw", "version": 2, "source": "test", "elements": [iframe("page", PAGE)], "appState": {}, "files": {}}))
    for command, params in (("embed_browser", {"id": "page", "operation": "inspect"}), ("set_active_embed", {"id": "page"}), ("browser_audio", {})):
        done = desktop.run(steps.program, "--file", file, command, json.dumps(params))
        assert done.returncode and "BROWSER_HOST_UNAVAILABLE" in done.stderr and "cutboard FILE" in done.stderr, done


if __name__ == "__main__":
    steps = Steps(__doc__)
    steps.run("switch drawings", switch_drawings)
    steps.run("using a page", with_page(using))
    steps.run("beside a person", with_page(beside_a_person))
    steps.run("anywhere", with_page(anywhere))
    steps.run("turned page", with_page(anywhere, angle=0.6))
    steps.run("broken pages", with_page(broken_pages))
    steps.run("page fullscreen", with_page(fullscreen))
    steps.run("handed over", with_page(handed_over))
    steps.run("over MCP", with_page(over_mcp))
    steps.run("generating", with_page(generating, x=5000))
    steps.run("without a window", without_a_window)
    steps.end()
