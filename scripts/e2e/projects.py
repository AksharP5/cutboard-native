"""Works on a project, which is a folder of drawings, in the real program: its pages, new ones, and new projects.

    python3 scripts/e2e/projects.py [PROGRAM] [--shots FOLDER] [--only NAME]

Runs on a private desktop (see desktop.py). Says what each step came to, and fails when any did.
"""

import time

from documents import box, cli, draw, ids, write
from program import Steps

NEW_PAGE = (1452, 948)
PIN = (1534, 34)


def row(i):
    return 1450, 125 + 36 * i


def palette(s, words):
    s.hands.key("ctrl+/")
    time.sleep(0.3)
    s.hands.type(words)
    s.hands.key("Enter")
    time.sleep(0.4)


def is_marked(d, i):
    """Whether the list has this row, as the drawing in the window."""
    return d.pixel(1580, row(i)[1]) == (241, 240, 255)


def is_shown(d, name):
    d.wait_for(lambda: d.title() == f"{name} - Cutboard", f"title of {name}")


def pages(d, start):
    """The pages of the folder: opening one asks about unsaved work, and a new one is only made after that."""
    folder = d.home / "Trip"
    one, two = (write(folder / f"{name}.excalidraw", box(name)) for name in ("One", "Two"))
    (folder / "notes.txt").write_text("no page")
    s = start(one)
    palette(s, "pages")
    s.shot("pages")
    # Otherwise drawing closes it.
    s.hands.click(*PIN)
    draw(s)
    s.hands.click(*row(1))
    s.wait_for_question()
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert d.title() == "One.excalidraw (unsaved) - Cutboard", d.title()

    new = folder / "Three.excalidraw"
    d.choose(folder / "Three")
    s.hands.click(*NEW_PAGE)
    s.wait_for_question()
    s.shot("pages-question")
    assert not new.exists()
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert not new.exists()

    s.hands.click(*row(1))
    s.wait_for_question()
    s.hands.key("Enter")
    is_shown(d, "Two.excalidraw")
    assert len(ids(one)) == 2
    s.hands.click(*NEW_PAGE)
    is_shown(d, "Three.excalidraw")
    s.shot("pages-new")
    draw(s)
    s.path = new
    assert len(s.save()) == 1

    # A page that an agent makes meanwhile, and then the keyboard alone.
    cli(d, s.program.args[0], "--file", new, "page_create", '{"path":"%s"}' % (folder / "Zoo.excalidraw"))
    time.sleep(0.5)
    s.shot("pages-of-agent")
    s.hands.click(*row(3))
    is_shown(d, "Zoo.excalidraw")
    palette(s, "pages")
    s.hands.key("ArrowUp")
    s.hands.key("Enter")
    is_shown(d, "Two.excalidraw")
    assert ids(two) == ["Two"]


def projects(d, start):
    """A new project has a page, and one that is opened shows its pages while the drawing stays."""
    trip, new = d.home / "Trip", d.home / "Plans"
    one = write(trip / "One.excalidraw", box("One"))
    s = start()
    palette(s, "pages")
    s.shot("no-project")
    draw(s)
    d.choose(new)
    s.hands.click(30, 34)
    time.sleep(0.4)
    s.shot("menu")
    s.hands.key("Escape")
    palette(s, "new project")
    is_shown(d, "Untitled.excalidraw")
    assert [p.name for p in new.iterdir()] == ["Untitled.excalidraw"] and new.stat().st_mode & 0o777 == 0o700
    d.wait_for(lambda: is_marked(d, 0), "its page in the list, without anybody touching anything")
    s.shot("new-project")

    draw(s)
    d.choose(d.home / "Never")
    palette(s, "new project")
    s.wait_for_question()
    s.hands.key("Escape")
    s.wait_for_question(False)
    assert not (d.home / "Never").exists()

    s.path = new / "Untitled.excalidraw"
    s.save()
    d.choose(trip)
    palette(s, "new project")
    s.wait_for_question()
    s.shot("project-exists")
    assert ids(one) == ["One"] and len(list(trip.iterdir())) == 1
    s.hands.key("Escape")
    s.wait_for_question(False)

    draw(s, 700)
    palette(s, "open project")
    time.sleep(0.5)
    s.shot("open-project")
    assert d.title() == "Untitled.excalidraw (unsaved) - Cutboard", d.title()
    s.save()
    s.hands.click(*row(0))
    is_shown(d, "One.excalidraw")
    assert ids(one) == ["One"]


def main():
    steps = Steps(__doc__)
    for name, do in [("pages", pages), ("projects", projects)]:
        steps.run(name, do)
    steps.end()


if __name__ == "__main__":
    main()
