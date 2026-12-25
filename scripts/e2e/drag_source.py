"""A small window to drag something out of: `drag_source.py text WORDS` or `drag_source.py files PATH...`."""

import sys

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
from gi.repository import Gdk, Gio, GObject, Gtk

kind, *given = sys.argv[1:]


def show(app):
    window = Gtk.ApplicationWindow(application=app, title="source", decorated=False, default_width=200, default_height=200)
    source = Gtk.DragSource(actions=Gdk.DragAction.COPY)
    if kind == "files":
        value = GObject.Value(Gdk.FileList, Gdk.FileList.new_from_list([Gio.File.new_for_path(p) for p in given]))
    else:
        value = GObject.Value(GObject.TYPE_STRING, " ".join(given))
    source.set_content(Gdk.ContentProvider.new_for_value(value))
    window.set_child(Gtk.Label(label="drag me"))
    window.add_controller(source)
    window.present()


app = Gtk.Application(application_id="test.source", flags=Gio.ApplicationFlags.NON_UNIQUE)
app.connect("activate", show)
app.run([])
