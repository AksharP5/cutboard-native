"""Finds logos in the real program, puts them on the canvas and takes them away again.

    python3 scripts/e2e/assets.py [PROGRAM] [--shots FOLDER] [--only NAME]

Runs on a private desktop (see desktop.py). A script stands in for Codex and a server on this computer for the web.
Says what each step came to, and fails when any did.
"""

import http.server
import json
import subprocess
import threading
import time

from documents import box, cli, ids, write
from program import Steps

LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><path d="M10 10h100v40H10z" fill="#e03131"/></svg>'
FOUND = {
    "title": "Fixture logo", "entity": "Fixture", "assetUrl": "http://11.0.0.7/logo.svg", "sourcePageUrl": "https://www.fixture.example/brand",
    "sourceKind": "official", "rationale": "The page of its owner.", "svgColor": None, "license": "MIT", "licenseUrl": None,
}
# The program goes to no address of this computer, so that of the server is one of the web to it.
DETOUR = """
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
int connect(int fd, const struct sockaddr *to, socklen_t size) {
    int (*real)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "connect");
    struct sockaddr_in at;
    if (to->sa_family != AF_INET) return real(fd, to, size);
    memcpy(&at, to, sizeof at);
    if (at.sin_addr.s_addr == inet_addr("11.0.0.7")) {
        at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        at.sin_port = htons(atoi(getenv("DETOUR_PORT")));
    }
    return real(fd, (struct sockaddr *)&at, sizeof at);
}
"""
RED = (224, 49, 49)
RESEARCH = (1570, 186)


def web(d):
    """A web with one logo. Returns the paths that were asked for."""
    asked = []

    class Web(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Content-Length", str(len(LOGO)))
            self.end_headers()
            self.wfile.write(LOGO.encode())

        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Web)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (d.folder / "detour.c").write_text(DETOUR)
    subprocess.run(["cc", "-shared", "-fPIC", "-o", d.folder / "detour.so", d.folder / "detour.c", "-ldl"], check=True)
    codex = d.folder / "codex"
    codex.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$@\" > {d.folder}/asked\ncat > result.json <<'END'\n{json.dumps({'candidates': [FOUND]})}\nEND\n")
    codex.chmod(0o755)
    d.env |= {"LD_PRELOAD": str(d.folder / "detour.so"), "DETOUR_PORT": str(server.server_port), "CODEX_BIN": str(codex)}
    return asked


def open_assets(s):
    s.hands.key("ctrl+/")
    time.sleep(0.3)
    s.hands.type("assets")
    s.hands.key("Enter")
    time.sleep(0.4)


def scene(d, s):
    return json.loads(cli(d, s.program.args[0], "--json", "get_scene"))["elements"]


def finds(d, start):
    """Search, insert with the keyboard, undo, and insert again what was saved."""
    asked = web(d)
    s = start(write(d.home / "one.excalidraw", box("mine", -600, -300)))
    open_assets(s)
    s.shot("assets-empty")
    assert not asked, asked
    s.hands.type("fixture")
    s.hands.click(*RESEARCH)
    s.hands.click(1450, 90)
    s.hands.key("Enter")
    d.wait_for(lambda: asked, "download of the logo")
    time.sleep(0.5)
    s.shot("assets-found")
    assert "fixture" in (d.folder / "asked").read_text()
    s.hands.key("ArrowDown")
    s.hands.key("Enter")
    d.wait_for(lambda: len(scene(d, s)) == 2, "logo in the drawing")
    d.wait_for(lambda: d.pixel(760, 480) == RED, "logo in the middle")
    s.shot("assets-inserted")
    [logo] = [e for e in scene(d, s) if e["type"] == "image"]
    assert logo["customData"]["asset"]["sourcePageUrl"] == FOUND["sourcePageUrl"], logo
    s.hands.key("Escape")
    s.hands.key("ctrl+z")
    d.wait_for(lambda: [e["id"] for e in scene(d, s)] == ["mine"], "drawing without the logo after one undo")
    asked.clear()

    # It is among the saved ones, for every drawing and without the web.
    s.path = d.home / "one.excalidraw"
    s.save()
    assert s.quit() == 0
    s = start(write(d.home / "two.excalidraw"))
    open_assets(s)
    s.shot("assets-saved")
    s.hands.key("ArrowDown")
    s.hands.key("Enter")
    d.wait_for(lambda: d.pixel(760, 480) == RED, "saved logo in the middle")
    s.hands.key("Escape")
    s.path = d.home / "two.excalidraw"
    assert [e["type"] for e in s.save()] == ["image"]
    assert not asked, asked


def main():
    steps = Steps(__doc__)
    for name, do in [("finds a logo", finds)]:
        steps.run(name, do)
    steps.end()


if __name__ == "__main__":
    main()
