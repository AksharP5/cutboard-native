"""A small window to drag something out of: `drag_source.py text WORDS`, `drag_source.py files PATH...` as programs made
with GTK offer them, or `drag_source.py uris PATH...` as others do. Ends once it is dropped."""

import sys

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
from gi.repository import Gdk, Gio, GLib, Gtk

kind, *given = sys.argv[1:]


def show(app):
    window = Gtk.ApplicationWindow(application=app, title="source", decorated=False, default_width=200, default_height=200)
    source = Gtk.DragSource(actions=Gdk.DragAction.COPY)
    if kind == "files":
        content = Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_list([Gio.File.new_for_path(p) for p in given]))
    elif kind == "uris":
        addresses = "".join(Gio.File.new_for_path(p).get_uri() + "\r\n" for p in given)
        content = Gdk.ContentProvider.new_for_bytes("text/uri-list", GLib.Bytes.new(addresses.encode()))
    else:
        content = Gdk.ContentProvider.new_for_value(" ".join(given))
    source.set_content(content)
    source.connect("drag-end", lambda *_: app.quit())
    window.set_child(Gtk.Label(label="drag me"))
    window.add_controller(source)
    window.present()


app = Gtk.Application(application_id="test.source", flags=Gio.ApplicationFlags.NON_UNIQUE)
app.connect("activate", show)
app.run([])
