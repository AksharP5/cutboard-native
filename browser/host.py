#!/usr/bin/env python3
"""Anonymous WebKit view. JSON frame headers are followed by exact Cairo BGRA bytes."""

import base64
import io
import json
import math
import os
import shutil
import signal
import stat
import sys
import tempfile
import uuid
from dataclasses import dataclass
from collections import deque

MAX_FRAME_BYTES = 64 * 1024 * 1024
MAX_DIMENSION = 16384
MAX_REQUEST_BYTES = 32 * 1024 * 1024
MAX_QUEUED_REQUESTS = 64
MAX_ACTIVE_DOWNLOADS = 16
MAX_TERMINAL_DOWNLOADS = 64
MAX_PENDING_DIALOGS = 8
MAX_DIALOG_MESSAGE_BYTES = 16 * 1024
MAX_DIALOG_TEXT_BYTES = 64 * 1024
MAX_POPUPS = 8
MAX_FILE_CHOOSER_PATHS = 1000
MAX_FILE_CHOOSER_MIME_TYPES = 128
MAX_FILE_CHOOSER_MIME_BYTES = 16 * 1024
MAX_OPTION_MENU_ITEMS = 4096
MAX_OPTION_MENU_TEXT_BYTES = 256 * 1024
INPUT_METHODS = {"pointer", "key", "scroll", "ime", "focus"}


def metadata_text(value, limit):
    text = value if isinstance(value, str) else ""
    return text.replace("\0", "").encode("utf-8", "replace")[:limit].decode("utf-8", "ignore")


def download_name(value):
    name = metadata_text(value, 4096).replace("\\", "/").rsplit("/", 1)[-1]
    name = metadata_text("".join(character for character in name if ord(character) >= 32), 255)
    return name if name and name not in (".", "..") else "download"


@dataclass
class DownloadTransfer:
    id: str
    download: object | None
    uri: str
    suggested_name: str = "download"
    status: str = "requested"
    destination: str | None = None
    received_bytes: int = 0
    total_bytes: int | None = None
    error: str | None = None
    progress_source: int | None = None
    emitted: dict | None = None
    staging: str | None = None
    staging_identity: tuple[int, int] | None = None

    def record(self):
        return {"id": self.id, "uri": self.uri, "suggestedName": self.suggested_name,
                "status": self.status, "destination": self.destination,
                "receivedBytes": self.received_bytes, "totalBytes": self.total_bytes,
                "error": self.error}


@dataclass
class ScriptDialogRequest:
    id: str
    dialog: object
    type: str
    message: str
    default_text: str | None
    popup_id: str | None = None

    def record(self):
        return {"id": self.id, "type": self.type, "message": self.message, "defaultText": self.default_text, "popupId": self.popup_id}


@dataclass
class FileChooserRequest:
    id: str
    request: object
    popup_id: str | None
    multiple: bool
    mime_types: list[str] | None

    def record(self):
        return {"id": self.id, "popupId": self.popup_id, "multiple": self.multiple, "mimeTypes": self.mime_types}


@dataclass
class OptionMenuRequest:
    id: str
    menu: object
    popup_id: str | None
    items: list[dict]

    def record(self):
        return {"id": self.id, "popupId": self.popup_id, "items": self.items}


@dataclass
class ColorChooserRequest:
    id: str
    request: object
    popup_id: str | None

    def record(self):
        color = self.request.get_rgba()
        return {"id": self.id, "popupId": self.popup_id,
                "rgba": [color.red, color.green, color.blue, color.alpha]}


def output(message, pixels=None, max_bytes=None):
    stream = sys.stdout.buffer
    encoded = json.dumps(message, ensure_ascii=False, allow_nan=False).encode()
    if max_bytes is not None and len(encoded) > max_bytes:
        raise RequestError("SCREENSHOT_TOO_LARGE", "Encoded screenshot response exceeds 64 MiB")
    stream.write(encoded + b"\n")
    if pixels is not None:
        stream.write(pixels)
    stream.flush()


class RequestError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def fields(params, allowed):
    if not isinstance(params, dict):
        raise RequestError("INVALID_PARAMS", "params must be an object")
    unknown = params.keys() - allowed
    if unknown:
        raise RequestError("INVALID_PARAMS", "Unknown parameter: " + sorted(unknown)[0])


def number(params, name, default=None):
    value = params.get(name, default)
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value):
        raise RequestError("INVALID_PARAMS", name + " must be finite")
    return value


def string(params, name):
    value = params.get(name)
    if not isinstance(value, str):
        raise RequestError("INVALID_PARAMS", name + " must be a string")
    return value


def boolean(params, name, default=False):
    value = params.get(name, default)
    if not isinstance(value, bool):
        raise RequestError("INVALID_PARAMS", name + " must be a boolean")
    return value


def integer(params, name):
    value = params.get(name)
    if isinstance(value, bool) or not isinstance(value, int):
        raise RequestError("INVALID_PARAMS", name + " must be an integer")
    return value


def ime_text(params):
    text = string(params, "text")
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        raise RequestError("INVALID_PARAMS", "text must contain valid Unicode") from None
    return text


def utf16_length(text):
    return len(text.encode("utf-16-le")) // 2


def utf16_boundary(text, position):
    offset = 0
    for character in text:
        if offset == position:
            return True
        offset += 2 if ord(character) > 0xffff else 1
    return offset == position


@dataclass(frozen=True)
class Viewport:
    width: float
    height: float
    dpr: float
    generation: int

    @classmethod
    def parse(cls, params):
        width, height, dpr = (number(params, name) for name in ("width", "height", "dpr"))
        generation = params.get("generation")
        if isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
            raise RequestError("INVALID_PARAMS", "generation must be a nonnegative integer")
        if not 0 < width <= MAX_DIMENSION or not 0 < height <= MAX_DIMENSION or dpr <= 0:
            raise RequestError("INVALID_PARAMS", "Viewport dimensions and dpr must be positive; dimensions must be at most 16384")
        pixels_x, pixels_y = math.ceil(width * dpr), math.ceil(height * dpr)
        if max(pixels_x, pixels_y) > MAX_DIMENSION or pixels_x * pixels_y * 4 > MAX_FRAME_BYTES:
            raise RequestError("INVALID_PARAMS", "Viewport exceeds 16384 pixels or the 64 MiB frame limit")
        return cls(width, height, dpr, generation)


@dataclass
class PendingLoad:
    request_id: str | int
    uri: str
    generation: int
    committed: bool = False


@dataclass
class PopupView:
    id: str
    source_popup_id: str | None
    view: object
    ime: object
    viewport: Viewport
    zoom: float = 1.0
    serial: int = 0
    navigation_serial: int = 0
    ready: bool = False
    dirty: bool = True
    buttons: int = 0

    def record(self):
        return {"id": self.id, "sourcePopupId": self.source_popup_id,
                "title": metadata_text(self.view.get_title(), 1024), "uri": metadata_text(self.view.get_uri(), 4096),
                "ready": self.ready, "navigationSerial": self.navigation_serial}


def main():
    if not os.environ.get("DISPLAY"):
        output({"event": "error", "error": {"code": "UNAVAILABLE", "message": "The embedded browser helper requires XWayland or X11; the GPUI window can remain on Wayland"}})
        return 1
    # A parentless Wayland popup becomes a managed toplevel. An X11 popup is an
    # unmanaged internal rendering window, without changing GPUI's backend.
    os.environ["GDK_BACKEND"] = "x11"
    # WebKit classifies direct VIDEO fullscreen as invisible in our paint-only
    # popup. Keep muted playback advancing while GPUI presents its browser frame.
    os.environ["WEBKIT_GST_ALLOW_PLAYBACK_OF_INVISIBLE_VIDEOS"] = "1"
    # WebKit's website storage is ephemeral. Keep plugin/cache/temp files private too.
    with tempfile.TemporaryDirectory(prefix="cutboard-browser-") as scratch:
        os.chmod(scratch, 0o700)
        os.environ["XDG_CACHE_HOME"] = scratch + "/cache"
        os.environ["TMPDIR"] = scratch
        try:
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("Gdk", "3.0")
            gi.require_version("WebKit2", "4.1")
            import cairo
            from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2
        except (ImportError, ValueError) as error:
            output({"event": "error", "error": {"code": "UNAVAILABLE", "message": "WebKitGTK 4.1, GTK3, PyGObject and Pycairo are required: " + str(error)}})
            return 1

        if sys.byteorder != "little":
            output({"event": "error", "error": {"code": "UNAVAILABLE", "message": "The browser frame protocol requires little-endian Cairo BGRA"}})
            return 1
        initialized, _arguments = Gtk.init_check([])
        if not initialized:
            output({"event": "error", "error": {"code": "UNAVAILABLE", "message": "GTK cannot connect to the current Wayland or X11 display"}})
            return 1

        class NativeContext(WebKit2.InputMethodContext):
            def __init__(self, changed):
                super().__init__()
                self.changed = changed
                self.focused = False
                self.preedit = None
                self.surrounding = None
                self.caret = None
                self.available = False
                self.enabled = True
                self.connect("notify::input-purpose", self.purpose_changed)
                self.connect("notify::input-hints", lambda *_args: self.changed())

            def purpose_changed(self, *_args):
                self.available = False
                self.surrounding = None
                self.caret = None
                self.changed()

            def do_get_preedit(self):
                if self.preedit is None:
                    return "", [], 0
                text, cursor = self.preedit["text"], self.preedit["cursor"]
                return text, [WebKit2.InputMethodUnderline.new(0, utf16_length(text))], cursor

            def do_filter_key_event(self, _event):
                return False

            def do_set_enable_preedit(self, enabled):
                self.enabled = bool(enabled)

            def do_notify_focus_in(self):
                self.focused = True
                self.changed()

            def do_notify_focus_out(self):
                self.focused = False
                self.changed()

            def do_notify_surrounding(self, text, _length, cursor, selection):
                self.surrounding = {"text": text, "cursor": cursor, "selection": selection}
                self.available = True
                self.changed()

            def do_notify_cursor_area(self, x, y, width, height):
                self.caret = {"x": x, "y": y, "width": width, "height": height}
                self.changed()

            def do_reset(self):
                self.preedit = None
                self.changed()

            def deactivate(self):
                self.focused = False
                self.preedit = None
                # WebKit suppresses unchanged surrounding/caret notifications
                # across view focus changes. Keep its last observation hidden
                # while unfocused, rather than discarding the native mirror.
                self.changed()

            def invalidate(self):
                self.available = False
                self.surrounding = None
                self.caret = None
                self.deactivate()

            def compose(self, params):
                action = params.get("action")
                if action == "preedit":
                    fields(params, {"action", "text", "cursor"})
                    text, cursor = ime_text(params), integer(params, "cursor")
                    if not utf16_boundary(text, cursor):
                        raise RequestError("INVALID_PARAMS", "cursor must be a UTF16 boundary in text")
                    if not self.enabled:
                        raise RequestError("UNSUPPORTED", "This input does not support inline preedit")
                    if self.preedit is not None and self.preedit["text"] == text and self.preedit["cursor"] != cursor:
                        raise RequestError("UNSUPPORTED", "WebKit cannot move the preedit cursor without changing its text")
                elif action == "commit":
                    fields(params, {"action", "text"})
                    text = ime_text(params)
                elif action in ("cancel", "unmark"):
                    fields(params, {"action"})
                elif action == "delete":
                    fields(params, {"action", "offset", "count"})
                    offset, count = integer(params, "offset"), integer(params, "count")
                    if not self.available or self.surrounding is None:
                        raise RequestError("NOT_READY", "The focused input has not supplied surrounding text")
                    surrounding = self.surrounding
                    text = surrounding["text"]
                    cursor = utf16_length(text.encode("utf-8")[:surrounding["cursor"]].decode("utf-8"))
                    if count < 0 or not utf16_boundary(text, cursor + offset) or not utf16_boundary(text, cursor + offset + count):
                        raise RequestError("INVALID_PARAMS", "Deletion must stay within surrounding text at UTF16 boundaries")
                else:
                    raise RequestError("INVALID_PARAMS", "Unknown IME action")
                if action in ("cancel", "unmark") and self.preedit is None:
                    self.changed()
                    return {}
                if not self.focused:
                    raise RequestError("NOT_FOCUSED", "No editable browser field is focused")
                if action == "preedit":
                    if not text:
                        self.cancel()
                    else:
                        started = self.preedit is None
                        self.preedit = {"text": text, "cursor": cursor}
                        if started:
                            self.emit("preedit-started")
                        self.emit("preedit-changed")
                elif action in ("commit", "unmark"):
                    committed = text if action == "commit" else self.preedit["text"]
                    active = self.preedit is not None
                    # Confirm while WebKit still owns the marked composition.
                    self.emit("committed", committed)
                    self.preedit = None
                    if active:
                        self.emit("preedit-finished")
                elif action == "cancel":
                    self.cancel()
                elif action == "delete":
                    self.emit("delete-surrounding", offset, count)
                self.changed()
                return {}

            def cancel(self):
                if self.preedit is None:
                    return
                self.preedit = None
                self.emit("preedit-changed")
                self.emit("preedit-finished")

        class Host:
            def __init__(self):
                self.closed = False
                self.stopped = False
                self.viewport = None
                self.zoom = 1.0
                self.serial = 0
                self.load_serial = 0
                self.fullscreen_serial = 0
                self.fullscreen_id = None
                self.committed = False
                self.snapshot_pending = False
                self.dirty = False
                self.outstanding = None
                self.sequence = 0
                self.buttons = Gdk.ModifierType(0)
                self.input_buffer = bytearray()
                self.pending_load = None
                self.load_trace_remaining = 32 if os.environ.get("CUTBOARD_BROWSER_TRACE") == "1" else 0
                self.requests = deque()
                self.processing = False
                self.processing_id = None
                self.after_request = None
                self.pump_scheduled = False
                self.ime_subscribed = False
                self.ime_serial = 0
                self.ime_idle = None
                self.ime_dirty = False
                self.downloads = {}
                self.live_downloads = {}
                self.dialogs = {}
                self.dismissed_dialogs = {}
                self.file_choosers = {}
                self.option_menus = {}
                self.color_choosers = {}
                self.popups = {}
                self.popup_notice = None
                self.selected_popup_id = None
                self.presentation_serial = 0
                self.popup_viewport = Viewport(640, 480, 1.0, 0)
                self.popups_idle = None
                self.popups_emitted = None
                self.close_timeout = None
                self.context = WebKit2.WebContext.new_ephemeral()
                self.context.connect("download-started", self.download_started)
                self.view = WebKit2.WebView(web_context=self.context)
                self.view.get_settings().set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
                self.view.get_settings().set_enable_write_console_messages_to_stdout(False)
                self.view.set_background_color(Gdk.RGBA(0, 0, 0, 0))
                self.view.set_is_muted(True)
                self.audio_emitted = self.audio_state()
                self.view.connect("notify::is-muted", self.audio_changed)
                self.view.connect("notify::is-playing-audio", self.audio_changed)
                self.view.connect("script-dialog", self.script_dialog)
                self.view.connect("run-file-chooser", self.file_chooser)
                self.view.connect("show-option-menu", self.option_menu)
                self.view.connect("run-color-chooser", self.color_chooser)
                self.ime = NativeContext(lambda: self.ime_changed(None))
                self.view.set_input_method_context(self.ime)
                # An OffscreenWindow does not set WebKit's IsInWindow activity bit,
                # which prevents all media loads. The invisible popup supplies it.
                self.window = Gtk.Window(type=Gtk.WindowType.POPUP)
                self.window.set_title("Cutboard embedded content")
                self.window.set_opacity(0)
                self.window.set_decorated(False)
                self.window.set_skip_taskbar_hint(True)
                self.window.set_skip_pager_hint(True)
                self.window.set_accept_focus(False)
                self.window.set_focus_on_map(False)
                self.window.input_shape_combine_region(cairo.Region())
                self.window.connect("realize", self.realized)
                self.window.connect("set-focus", self.view_focused)
                self.fixed = Gtk.Fixed()
                self.window.add(self.fixed)
                self.fixed.put(self.view, 0, 0)
                self.view.connect_after("draw", self.draw)
                self.view.connect("load-changed", self.load_changed)
                self.view.connect("load-failed", self.load_failed)
                self.view.connect("web-process-terminated", self.process_terminated)
                self.view.connect("enter-fullscreen", self.enter_fullscreen)
                self.view.connect("leave-fullscreen", self.leave_fullscreen)
                self.view.connect("create", self.create_popup)
                self.seat = Gdk.Display.get_default().get_default_seat()
                self.pointer_device = self.seat.get_pointer()
                self.keyboard_device = self.seat.get_keyboard()
                os.set_blocking(sys.stdin.fileno(), False)
                GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.read)
                GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, self.close)
                GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, self.close)

            def realized(self, widget):
                # The invisible renderer must never intercept desktop input.
                native = widget.get_window()
                native.set_opacity(0)
                native.input_shape_combine_region(cairo.Region(), 0, 0)

            def error(self, code, message, request_id=None):
                payload = {"error": {"code": code, "message": message}}
                if request_id is not None:
                    payload["id"] = request_id
                else:
                    payload["event"] = "error"
                output(payload)

            def audio_state(self):
                return {"muted": self.view.get_is_muted(), "playingAudio": any(view.is_playing_audio() for view in [self.view, *(item.view for item in self.popups.values())])}

            def audio_changed(self, *_args):
                state = self.audio_state()
                if not self.closed and state != self.audio_emitted:
                    self.audio_emitted = state
                    output({"event": "audio", "audio": state})

            def popup(self, identity):
                if not isinstance(identity, str) or identity not in self.popups:
                    raise RequestError("NOT_FOUND", "No live popup has this id")
                return self.popups[identity]

            def popup_error(self, identity, code, message):
                if not self.closed:
                    message = metadata_text(message, 2048)
                    self.popup_notice = {"popupId": identity, "code": code, "message": message}
                    output({"event": "popup_error", "popupId": identity,
                            "error": {"code": code, "message": message}})
                    self.emit_popups()

            def view_state(self, identity):
                return self if identity is None else self.popup(identity)

            def target(self, identity=None):
                state = self.view_state(identity)
                return {"popupId": identity, "presentationSerial": self.presentation_serial,
                        "navigationSerial": self.load_serial if identity is None else state.navigation_serial,
                        "generation": state.viewport.generation if state.viewport else 0}

            def view_identity(self, identity):
                state = self.view_state(identity)
                return (identity, state.serial, self.load_serial if identity is None else state.navigation_serial)

            def popup_state(self):
                return {"popups": [item.record() for item in self.popups.values()],
                        "selectedPopupId": self.selected_popup_id, "target": self.target(self.selected_popup_id),
                        "lastNotice": self.popup_notice}

            def emit_popups(self):
                self.popups_idle = None
                if self.closed:
                    return False
                state = self.popup_state()
                if state != self.popups_emitted:
                    self.popups_emitted = state
                    output({"event": "popups", **state})
                return False

            def popup_metadata_changed(self, *_args):
                if not self.closed and self.popups_idle is None:
                    self.popups_idle = GLib.idle_add(self.emit_popups)

            def view_focused(self, _window, view):
                if self.closed or view is None:
                    return
                identity = None if view == self.view else next((item.id for item in self.popups.values() if item.view == view), False)
                if identity is not False and identity != self.selected_popup_id:
                    if identity is None or self.popups[identity].ready:
                        self.select_popup(identity)

            def select_popup(self, identity):
                state = self.view_state(identity)
                if identity is not None and not state.ready:
                    raise RequestError("NOT_READY", "The popup is not presentable yet")
                previous = self.view_state(self.selected_popup_id)
                previous.buttons = Gdk.ModifierType(0)
                previous.ime.deactivate()
                self.presentation_serial += 1
                self.selected_popup_id = identity
                self.outstanding = None
                state.dirty = True
                if state.view.get_realized():
                    state.view.get_window().raise_()
                    self.window.set_focus(state.view)
                    state.view.grab_focus()
                    event = Gdk.Event.new(Gdk.EventType.FOCUS_CHANGE)
                    event.window, event.send_event, event.in_ = state.view.get_window(), True, True
                    state.view.event(event)
                self.emit_popups()
                self.ime_changed(identity)
                self.capture()
                return {"selectedPopupId": identity}

            def create_popup(self, originating, _action):
                if self.closed or len(self.popups) >= MAX_POPUPS:
                    if not self.closed:
                        self.popup_error(None, "POPUP_LIMIT", "At most 8 popups may be open")
                    return None
                identity = str(uuid.uuid4())
                opener = next((item.id for item in self.popups.values() if item.view == originating), None)
                view = WebKit2.WebView.new_with_related_view(originating)
                view.set_is_muted(self.view.get_is_muted())
                context = NativeContext(lambda: self.ime_changed(identity))
                view.set_input_method_context(context)
                item = PopupView(identity, opener, view, context, self.popup_viewport)
                self.popups[identity] = item
                view.connect("script-dialog", self.script_dialog, identity)
                view.connect("run-file-chooser", self.file_chooser, identity)
                view.connect("show-option-menu", self.option_menu, identity)
                view.connect("run-color-chooser", self.color_chooser, identity)
                view.connect("create", self.create_popup)
                view.connect("ready-to-show", self.popup_ready, identity)
                view.connect("close", self.popup_closed, identity)
                view.connect("load-changed", self.popup_loaded, identity)
                view.connect("load-failed", self.popup_load_failed, identity)
                view.connect("notify::title", self.popup_metadata_changed)
                view.connect("notify::uri", self.popup_metadata_changed)
                view.connect("notify::is-muted", self.audio_changed)
                view.connect("notify::is-playing-audio", self.audio_changed)
                view.connect("web-process-terminated", self.popup_terminated, identity)
                view.connect("enter-fullscreen", self.popup_fullscreen)
                view.connect("leave-fullscreen", lambda *_args: True)
                for signal_name, kind in (("context-menu", "context_menu"), ("print", "print")):
                    view.connect(signal_name, self.popup_native_ui, identity, kind)
                view.connect_after("draw", self.draw, identity)
                self.emit_popups()
                return view

            def popup_ready(self, view, identity):
                if self.closed or identity not in self.popups:
                    return
                self.fixed.put(view, 0, 0)
                view.show()
                self.apply_viewport(self.popup_viewport, self.popups[identity])
                self.popups[identity].ready = True
                self.select_popup(identity)

            def popup_loaded(self, _view, event, identity):
                item = self.popups.get(identity)
                if item is None or self.closed:
                    return
                if event == WebKit2.LoadEvent.STARTED:
                    self.cancel_file_choosers(identity)
                    self.cancel_option_menus(identity)
                    self.cancel_color_choosers(identity)
                    item.navigation_serial += 1
                    item.ime.invalidate()
                    item.buttons = Gdk.ModifierType(0)
                item.dirty = True
                self.emit_popups()
                self.capture()

            def popup_load_failed(self, _view, _event, _uri, error, identity):
                if identity in self.popups and not error.matches(WebKit2.network_error_quark(), WebKit2.NetworkError.CANCELLED):
                    self.popup_error(identity, "POPUP_LOAD_FAILED", str(error))
                return False

            def popup_closed(self, view, identity):
                item = self.popups.get(identity)
                if item is None:
                    return
                self.cancel_file_choosers(identity)
                self.cancel_option_menus(identity)
                self.cancel_color_choosers(identity)
                if self.closed:
                    del self.popups[identity]
                    GLib.idle_add(lambda: (view.destroy(), False)[1])
                    return
                if self.selected_popup_id == identity:
                    opener = self.popups.get(item.source_popup_id)
                    self.select_popup(opener.id if opener and opener.ready else None)
                del self.popups[identity]
                self.emit_popups()
                self.audio_changed()

                def destroyed():
                    for key, request in list(self.dialogs.items()):
                        if request.popup_id == identity:
                            del self.dialogs[key]
                            self.settle_dialog(request)
                    self.emit_dialogs()
                    view.destroy()
                    return False
                GLib.idle_add(destroyed)

            def popup_terminated(self, view, _reason, identity):
                if not self.closed and identity in self.popups:
                    self.popup_error(identity, "POPUP_PROCESS_TERMINATED", "The popup WebProcess terminated")
                    self.popup_closed(view, identity)

            def popup_fullscreen(self, view):
                identity = next((item.id for item in self.popups.values() if item.view == view), None)
                self.popup_error(identity, "POPUP_FULLSCREEN_UNSUPPORTED", "Popup fullscreen is not supported")
                return True

            def popup_native_ui(self, _view, *args):
                identity, kind = args[-2:]
                try:
                    self.popup_error(identity, "POPUP_" + kind.upper() + "_UNSUPPORTED", "Popup " + kind.replace("_", " ") + " is not supported")
                except Exception as error:
                    self.popup_error(identity, "POPUP_NATIVE_UI_FAILED", str(error))
                return True

            def color_chooser_state(self):
                return {"choosers": [item.record() for item in self.color_choosers.values()], "lastNotice": self.popup_notice}

            def emit_color_choosers(self):
                if not self.closed:
                    output({"event": "color_choosers", **self.color_chooser_state()})

            def color_chooser_finished(self, _request, identity):
                if self.color_choosers.pop(identity, None) is not None:
                    self.emit_color_choosers()

            def color_chooser_changed(self, _request, _property, identity):
                if identity in self.color_choosers:
                    self.emit_color_choosers()

            def cancel_color_choosers(self, popup_id):
                owned = [item for item in self.color_choosers.values() if item.popup_id == popup_id]
                for item in owned:
                    del self.color_choosers[item.id]
                    item.request.cancel()
                if owned:
                    self.emit_color_choosers()

            def color_chooser(self, _view, request, popup_id=None):
                try:
                    self.cancel_color_choosers(popup_id)
                    if self.closed:
                        request.cancel()
                        return True
                    if len(self.color_choosers) >= MAX_POPUPS + 1:
                        raise RequestError("COLOR_CHOOSER_LIMIT", "At most 9 color requests may be pending")
                    item = ColorChooserRequest(str(uuid.uuid4()), request, popup_id)
                    self.color_choosers[item.id] = item
                    request.connect("finished", self.color_chooser_finished, item.id)
                    request.connect("notify::rgba", self.color_chooser_changed, item.id)
                    self.emit_color_choosers()
                except Exception as error:
                    request.cancel()
                    code = error.code if isinstance(error, RequestError) else "COLOR_CHOOSER_FAILED"
                    self.popup_error(popup_id, code, str(error))
                    self.emit_color_choosers()
                return True

            def decide_color_chooser(self, params, action):
                fields(params, {"chooserId", "rgba"} if action != "cancel" else {"chooserId"})
                identity = string(params, "chooserId")
                try:
                    if len(identity) != 36:
                        raise ValueError()
                    identity = str(uuid.UUID(identity))
                except ValueError:
                    raise RequestError("INVALID_PARAMS", "chooserId must be a UUID") from None
                color = None
                if "rgba" in params or action == "set":
                    values = params.get("rgba")
                    if not isinstance(values, list) or len(values) != 4 or any(
                            isinstance(value, bool) or not isinstance(value, (float, int))
                            or not math.isfinite(value) or not 0 <= value <= 1 for value in values):
                        raise RequestError("INVALID_PARAMS", "rgba must contain four finite numeric channels between 0 and 1")
                    color = Gdk.RGBA(*values)
                item = self.color_choosers.get(identity)
                if item is None:
                    raise RequestError("NOT_FOUND", "No pending color request has this id")
                if action == "set":
                    item.request.set_rgba(color)
                    return {"chooser": item.record()}
                del self.color_choosers[identity]
                try:
                    if action == "cancel":
                        item.request.cancel()
                    else:
                        if color is not None:
                            item.request.set_rgba(color)
                        item.request.finish()
                finally:
                    self.emit_color_choosers()
                return {"cancelled" if action == "cancel" else "finished": True, "chooserId": identity}

            def option_menu_state(self):
                return {"menus": [item.record() for item in self.option_menus.values()], "lastNotice": self.popup_notice}

            def emit_option_menus(self):
                if not self.closed:
                    output({"event": "option_menus", **self.option_menu_state()})

            def option_menu_closed(self, _menu, identity):
                if self.option_menus.pop(identity, None) is not None:
                    self.emit_option_menus()

            def cancel_option_menus(self, popup_id):
                owned = [item for item in self.option_menus.values() if item.popup_id == popup_id]
                for item in owned:
                    del self.option_menus[item.id]
                    item.menu.close()
                if owned:
                    self.emit_option_menus()

            def option_menu(self, _view, menu, _event, _rectangle, popup_id=None):
                try:
                    self.cancel_option_menus(popup_id)
                    if self.closed:
                        menu.close()
                        return True
                    if len(self.option_menus) >= MAX_POPUPS + 1:
                        raise RequestError("OPTION_MENU_LIMIT", "At most 9 option menus may be pending")
                    count = menu.get_n_items()
                    if count > MAX_OPTION_MENU_ITEMS:
                        raise RequestError("OPTION_MENU_TOO_LARGE", "Option menus may contain at most 4096 items")
                    items, text_bytes = [], 0
                    for index in range(count):
                        native = menu.get_item(index)
                        label, tooltip = native.get_label(), native.get_tooltip()
                        text_bytes += len(label.encode("utf-8")) + (len(tooltip.encode("utf-8")) if tooltip is not None else 0)
                        if text_bytes > MAX_OPTION_MENU_TEXT_BYTES:
                            raise RequestError("OPTION_MENU_TOO_LARGE", "Option menu labels and tooltips exceed 256 KiB")
                        items.append({"index": index, "label": label, "tooltip": tooltip,
                                      "enabled": native.is_enabled(), "selected": native.is_selected(),
                                      "groupLabel": native.is_group_label(), "groupChild": native.is_group_child()})
                    item = OptionMenuRequest(str(uuid.uuid4()), menu, popup_id, items)
                    self.option_menus[item.id] = item
                    menu.connect("close", self.option_menu_closed, item.id)
                    self.emit_option_menus()
                except Exception as error:
                    menu.close()
                    code = error.code if isinstance(error, RequestError) else "OPTION_MENU_FAILED"
                    self.popup_error(popup_id, code, str(error))
                    self.emit_option_menus()
                return True

            def decide_option_menu(self, params, select):
                fields(params, {"menuId", "index"} if select else {"menuId"})
                identity = string(params, "menuId")
                try:
                    if len(identity) != 36:
                        raise ValueError()
                    identity = str(uuid.UUID(identity))
                except ValueError:
                    raise RequestError("INVALID_PARAMS", "menuId must be a UUID") from None
                item = self.option_menus.get(identity)
                if item is None:
                    raise RequestError("NOT_FOUND", "No pending option menu has this id")
                if select:
                    index = integer(params, "index")
                    if not 0 <= index < len(item.items):
                        raise RequestError("INVALID_PARAMS", "index must identify an option menu item")
                    selected = item.items[index]
                    if not selected["enabled"] or selected["groupLabel"]:
                        raise RequestError("INVALID_PARAMS", "The option menu item is not selectable")
                del self.option_menus[identity]
                try:
                    if select:
                        item.menu.activate_item(index)
                finally:
                    # select_item previews and close can commit that preview.
                    # Only an explicit final choice may activate an item.
                    item.menu.close()
                    self.emit_option_menus()
                return {"submitted": True, "menuId": identity, "index": index} if select else {"cancelled": True, "menuId": identity}

            def file_chooser_state(self):
                return {"choosers": [item.record() for item in self.file_choosers.values()], "lastNotice": self.popup_notice}

            def emit_file_choosers(self):
                if not self.closed:
                    output({"event": "file_choosers", **self.file_chooser_state()})

            def cancel_file_choosers(self, popup_id):
                owned = [item for item in self.file_choosers.values() if item.popup_id == popup_id]
                for item in owned:
                    del self.file_choosers[item.id]
                    item.request.cancel()
                if owned:
                    self.emit_file_choosers()

            def file_chooser(self, _view, request, popup_id=None):
                # A strong Python reference retains this GObject. The signal's
                # next request already invalidated the prior native listener.
                try:
                    self.cancel_file_choosers(popup_id)
                    if self.closed:
                        request.cancel()
                        return True
                    if len(self.file_choosers) >= MAX_POPUPS + 1:
                        raise RequestError("FILE_CHOOSER_LIMIT", "At most 9 file requests may be pending")
                    mime_types = request.get_mime_types()
                    if mime_types is not None and (len(mime_types) > MAX_FILE_CHOOSER_MIME_TYPES
                            or sum(len(value.encode("utf-8")) for value in mime_types) > MAX_FILE_CHOOSER_MIME_BYTES):
                        raise RequestError("FILE_CHOOSER_TOO_LARGE", "File request MIME types exceed 128 entries or 16 KiB")
                    item = FileChooserRequest(str(uuid.uuid4()), request, popup_id, request.get_select_multiple(), mime_types)
                    self.file_choosers[item.id] = item
                    self.emit_file_choosers()
                except Exception as error:
                    request.cancel()
                    code = error.code if isinstance(error, RequestError) else "FILE_CHOOSER_FAILED"
                    self.popup_error(popup_id, code, str(error))
                    self.emit_file_choosers()
                return True

            def decide_file_chooser(self, params, select):
                fields(params, {"chooserId", "paths"} if select else {"chooserId"})
                identity = string(params, "chooserId")
                try:
                    if len(identity) != 36:
                        raise ValueError()
                    identity = str(uuid.UUID(identity))
                except ValueError:
                    raise RequestError("INVALID_PARAMS", "chooserId must be a UUID") from None
                item = self.file_choosers.get(identity)
                if item is None:
                    raise RequestError("NOT_FOUND", "No pending file request has this id")
                paths = params.get("paths")
                if select:
                    if not isinstance(paths, list) or not 1 <= len(paths) <= MAX_FILE_CHOOSER_PATHS:
                        raise RequestError("INVALID_PARAMS", "paths must contain 1 to 1000 files")
                    if not item.multiple and len(paths) != 1:
                        raise RequestError("INVALID_PARAMS", "This file request accepts only one file")
                    for path in paths:
                        if not isinstance(path, str) or "\0" in path or not os.path.isabs(path):
                            raise RequestError("INVALID_PARAMS", "File paths must be absolute strings without NUL")
                        try:
                            path.encode("utf-8")
                        except UnicodeError:
                            raise RequestError("INVALID_PARAMS", "File paths must contain valid Unicode") from None
                        try:
                            selectable = stat.S_ISREG(os.stat(path).st_mode) and os.access(path, os.R_OK)
                        except OSError:
                            selectable = False
                        if not selectable:
                            raise RequestError("FILE_NOT_SELECTABLE", "File path is not a readable regular file: " + metadata_text(path, 1024))
                del self.file_choosers[identity]
                try:
                    if select:
                        # WebKitGTK URL-decodes these filesystem paths. Escape only
                        # literal percent signs so it reads the validated files.
                        item.request.select_files([path.replace("%", "%25") for path in paths])
                    else:
                        item.request.cancel()
                except Exception as error:
                    item.request.cancel()
                    self.popup_error(item.popup_id, "FILE_CHOOSER_FAILED", str(error))
                    raise RequestError("FILE_CHOOSER_FAILED", str(error)) from None
                finally:
                    self.emit_file_choosers()
                return {"submitted" if select else "cancelled": True, "chooserId": identity}

            def input_state(self, params):
                identity = params.get("popupId")
                target = params.get("target")
                if not isinstance(target, dict) or target.keys() != {"popupId", "presentationSerial", "navigationSerial", "generation"}:
                    raise RequestError("INVALID_PARAMS", "target must be a complete browser presentation stamp")
                for key in ("presentationSerial", "navigationSerial", "generation"):
                    if isinstance(target[key], bool) or not isinstance(target[key], int) or target[key] < 0:
                        raise RequestError("INVALID_PARAMS", "target counters must be nonnegative integers")
                if target["presentationSerial"] != self.presentation_serial or target["popupId"] != identity:
                    raise RequestError("STALE_VIEW", "The browser presentation changed before input delivery")
                state = self.view_state(identity)
                if target != self.target(identity):
                    raise RequestError("STALE_VIEW", "The browser presentation changed before input delivery")
                if identity != self.selected_popup_id:
                    raise RequestError("POPUP_NOT_SELECTED", "Input requires the selected browser view")
                if identity is None and not self.committed or identity is not None and not state.ready:
                    raise RequestError("NOT_READY", "The browser view is not ready for input")
                return state

            def emit_dialogs(self):
                if not self.closed:
                    output({"event": "dialogs", "dialogs": [dialog.record() for dialog in self.dialogs.values()]})

            def settle_dialog(self, request, accept=False, text=None):
                if request.type in ("confirm", "before_unload"):
                    # Actual WebKitGTK: true leaves on beforeunload, false stays.
                    request.dialog.confirm_set_confirmed(accept)
                elif request.type == "prompt" and accept:
                    request.dialog.prompt_set_text(text)
                request.dialog.close()

            def dismiss_dialog(self, request):
                # Closing inside script-dialog can invalidate WebKit's borrowed
                # signal argument. Keep its reference until the next main-loop turn.
                self.dismissed_dialogs[request.id] = request

                def dismissed(identity):
                    retained = self.dismissed_dialogs.pop(identity, None)
                    if retained is not None:
                        self.settle_dialog(retained)
                    return False

                GLib.idle_add(dismissed, request.id)

            def script_dialog(self, _view, dialog, popup_id=None):
                kind = {WebKit2.ScriptDialogType.ALERT: "alert", WebKit2.ScriptDialogType.CONFIRM: "confirm",
                        WebKit2.ScriptDialogType.PROMPT: "prompt", WebKit2.ScriptDialogType.BEFORE_UNLOAD_CONFIRM: "before_unload"}.get(dialog.get_dialog_type())
                # ref() returns an owned boxed wrapper. Keeping it alive permits
                # an asynchronous reply; returning True suppresses GTK's dialog.
                request = ScriptDialogRequest(str(uuid.uuid4()), dialog.ref(), kind, "", None, popup_id)
                if self.closed:
                    self.dismiss_dialog(request)
                    return True
                try:
                    if kind is None:
                        raise RequestError("DIALOG_UNSUPPORTED", "Unsupported script dialog type")
                    if len(self.dialogs) >= MAX_PENDING_DIALOGS:
                        raise RequestError("DIALOG_LIMIT", "At most 8 script dialogs may be pending")
                    request.message = dialog.get_message()
                    request.default_text = dialog.prompt_get_default_text() if kind == "prompt" else None
                    if len(request.message.encode("utf-8")) > MAX_DIALOG_MESSAGE_BYTES:
                        raise RequestError("DIALOG_TOO_LARGE", "Script dialog message exceeds 16 KiB")
                    if request.default_text is not None and len(request.default_text.encode("utf-8")) > MAX_DIALOG_TEXT_BYTES:
                        raise RequestError("DIALOG_TOO_LARGE", "Script dialog default text exceeds 64 KiB")
                    self.dialogs[request.id] = request
                    self.emit_dialogs()
                except Exception as error:
                    # A Python signal exception would let GTK run its default UI.
                    # Report it and safely settle the retained native request instead.
                    self.dialogs.pop(request.id, None)
                    self.dismiss_dialog(request)
                    code = error.code if isinstance(error, RequestError) else "DIALOG_FAILED"
                    message = str(error) if isinstance(error, RequestError) else metadata_text(str(error), 2048)
                    try:
                        if popup_id is None:
                            self.error(code, message)
                        else:
                            self.popup_error(popup_id, code, message)
                    except OSError:
                        GLib.idle_add(self.close)
                return True

            def respond_dialog(self, params):
                fields(params, {"dialogId", "accept", "text"})
                identity = string(params, "dialogId")
                try:
                    if len(identity) != 36:
                        raise ValueError()
                    identity = str(uuid.UUID(identity))
                except ValueError:
                    raise RequestError("INVALID_PARAMS", "dialogId must be a UUID") from None
                if "accept" not in params:
                    raise RequestError("INVALID_PARAMS", "accept must be a boolean")
                accept = boolean(params, "accept")
                request = self.dialogs.get(identity)
                if request is None:
                    raise RequestError("NOT_FOUND", "No pending script dialog has this id")
                if request.type == "alert" and not accept:
                    raise RequestError("INVALID_PARAMS", "An alert must be acknowledged with accept=true")
                text = None
                if request.type == "prompt" and accept:
                    text = string(params, "text")
                    try:
                        encoded = text.encode("utf-8")
                    except UnicodeError:
                        raise RequestError("INVALID_PARAMS", "text must contain valid Unicode") from None
                    if "\0" in text or len(encoded) > MAX_DIALOG_TEXT_BYTES:
                        raise RequestError("INVALID_PARAMS", "text must not contain NUL or exceed 64 KiB")
                elif "text" in params:
                    raise RequestError("INVALID_PARAMS", "text is only allowed when accepting a prompt")
                del self.dialogs[identity]
                self.settle_dialog(request, accept, text)
                self.emit_dialogs()
                return {"responded": True, "dialogId": identity}

            def emit_download(self, transfer):
                record = transfer.record()
                if not self.closed and transfer.id in self.downloads and record != transfer.emitted:
                    transfer.emitted = record
                    output({"event": "download", "download": record})

            def refresh_download(self, transfer):
                download = transfer.download
                if download is None:
                    return
                transfer.received_bytes = max(0, download.get_received_data_length())
                response = download.get_response()
                length = response.get_content_length() if response is not None else -1
                transfer.total_bytes = length if length >= 0 else None

            def flush_download(self, transfer):
                transfer.progress_source = None
                self.refresh_download(transfer)
                self.emit_download(transfer)
                return False

            def received_download(self, _download, _length, transfer):
                if self.closed or transfer.status not in ("requested", "in_progress"):
                    return
                if transfer.progress_source is None:
                    transfer.progress_source = GLib.timeout_add(100, self.flush_download, transfer)

            def terminal_download(self, transfer, status, error=None):
                if transfer.status in ("finished", "failed", "cancelled"):
                    return
                if transfer.progress_source is not None:
                    GLib.source_remove(transfer.progress_source)
                    transfer.progress_source = None
                self.refresh_download(transfer)
                if error and transfer.staging is not None:
                    error = error.replace(os.path.join(transfer.staging, "payload"), transfer.destination)
                    error = error.replace(transfer.staging, os.path.dirname(transfer.destination))
                transfer.status, transfer.error = status, metadata_text(error, 2048) if error else None
                self.emit_download(transfer)
                terminal = [key for key, value in self.downloads.items()
                            if value.status not in ("requested", "in_progress")]
                for key in terminal[:-MAX_TERMINAL_DOWNLOADS]:
                    del self.downloads[key]

            def failed_download(self, _download, error, transfer):
                self.terminal_download(transfer, "failed", str(error))

            def finished_download(self, _download, transfer):
                self.refresh_download(transfer)
                if transfer.status == "in_progress":
                    try:
                        # WebKit's Soup backend can delete an existing destination
                        # even with allow_overwrite=False. It only sees our private
                        # staging path; this link is the no-replace publication.
                        os.link(os.path.join(transfer.staging, "payload"), transfer.destination)
                    except OSError as error:
                        self.terminal_download(transfer, "failed", str(error))
                    else:
                        self.terminal_download(transfer, "finished")
                self.emit_download(transfer)
                transfer.download = None
                self.cleanup_download(transfer)
                self.live_downloads.pop(transfer.id, None)
                if self.closed and not self.live_downloads:
                    GLib.idle_add(self.finish_close)

            def cleanup_download(self, transfer):
                if transfer.staging is None:
                    return
                try:
                    current = os.lstat(transfer.staging)
                    if not stat.S_ISDIR(current.st_mode) or (current.st_dev, current.st_ino) != transfer.staging_identity:
                        raise OSError("The owned download staging directory changed")
                    shutil.rmtree(transfer.staging)
                    transfer.staging = None
                    transfer.staging_identity = None
                except OSError as error:
                    print("Download staging cleanup failed: " + str(error), file=sys.stderr)

            def decide_download(self, _download, suggested_name, transfer):
                # Returning True suppresses WebKit's default Downloads/HOME write.
                # An earlier save/cancel is authoritative, even before this response.
                transfer.suggested_name = download_name(suggested_name)
                if transfer.status == "in_progress":
                    # A pre-response destination is stored by WebKit, but its
                    # deferred destination callback exists only at this signal.
                    _download.set_destination(Gio.File.new_for_path(os.path.join(transfer.staging, "payload")).get_uri())
                elif transfer.status in ("failed", "cancelled"):
                    _download.cancel()
                self.refresh_download(transfer)
                self.emit_download(transfer)
                return True

            def download_started(self, _context, download):
                request = download.get_request()
                transfer = DownloadTransfer(str(uuid.uuid4()), download,
                                            metadata_text(request.get_uri() if request else "", 4096))
                active = len(self.live_downloads)
                self.downloads[transfer.id] = transfer
                # Display history can evict a cancelled record before WebKit's
                # asynchronous finished signal releases its files and live slot.
                self.live_downloads[transfer.id] = transfer
                download.connect("decide-destination", self.decide_download, transfer)
                download.connect("received-data", self.received_download, transfer)
                download.connect("failed", self.failed_download, transfer)
                download.connect("finished", self.finished_download, transfer)
                if self.closed or active >= MAX_ACTIVE_DOWNLOADS:
                    self.terminal_download(transfer, "failed", "DOWNLOAD_LIMIT: At most 16 downloads may be active")
                    download.cancel()

            def find_download(self, params):
                identity = string(params, "downloadId")
                transfer = self.downloads.get(identity)
                if transfer is None:
                    raise RequestError("NOT_FOUND", "No retained download has this id")
                return transfer

            def save_download(self, params):
                fields(params, {"downloadId", "path"})
                transfer = self.find_download(params)
                if transfer.status != "requested":
                    raise RequestError("DOWNLOAD_DECIDED", "The download already has a save or cancel decision")
                path = string(params, "path")
                try:
                    path_bytes = path.encode("utf-8")
                except UnicodeError:
                    raise RequestError("INVALID_PARAMS", "path must contain valid Unicode") from None
                if not os.path.isabs(path) or "\0" in path or len(path_bytes) > 4096:
                    raise RequestError("INVALID_PARAMS", "path must be an absolute filesystem path of at most 4096 UTF-8 bytes without NUL")
                if os.path.lexists(path):
                    raise RequestError("FILE_EXISTS", "The download destination already exists")
                transfer.status, transfer.destination = "in_progress", path
                try:
                    transfer.staging = tempfile.mkdtemp(prefix=".cutboard-download-", dir=os.path.dirname(path))
                    current = os.lstat(transfer.staging)
                    transfer.staging_identity = (current.st_dev, current.st_ino)
                except OSError as error:
                    self.terminal_download(transfer, "failed", str(error))
                    transfer.download.cancel()
                    return {"download": transfer.record()}
                transfer.download.set_allow_overwrite(False)
                transfer.download.set_destination(Gio.File.new_for_path(os.path.join(transfer.staging, "payload")).get_uri())
                self.refresh_download(transfer)
                self.emit_download(transfer)
                return {"download": transfer.record()}

            def cancel_download(self, params):
                fields(params, {"downloadId"})
                transfer = self.find_download(params)
                if transfer.status not in ("requested", "in_progress"):
                    raise RequestError("DOWNLOAD_TERMINAL", "The download already finished, failed, or was cancelled")
                self.terminal_download(transfer, "cancelled")
                transfer.download.cancel()
                return {"download": transfer.record()}

            def fullscreen_changed(self, value):
                if value != self.fullscreen_id:
                    self.fullscreen_id = value
                    output({"event": "fullscreen", "id": value})

            def reconcile_fullscreen(self, entered):
                if self.closed:
                    return
                self.fullscreen_serial += 1
                identity = (self.load_serial, self.fullscreen_serial)
                # The native signal precedes document.fullscreenElement changing.
                # Observe that root DOM transition, including opaque child frames.
                body = """
const read = () => window.cutboardEmbeds?.fullscreenId?.() ?? null;
const entered = %s;
if (!!document.fullscreenElement === entered) return read();
return await new Promise(resolve => {
  const finish = () => {
    clearTimeout(timeout); document.removeEventListener('fullscreenchange', changed);
    resolve(read());
  };
  const changed = () => { if (!!document.fullscreenElement === entered) finish(); };
  const timeout = setTimeout(finish, 2000);
  document.addEventListener('fullscreenchange', changed);
});
""" % ("true" if entered else "false")

                def reconciled(view, result, _data):
                    try:
                        value = view.call_async_javascript_function_finish(result)
                        if self.closed or identity != (self.load_serial, self.fullscreen_serial):
                            return
                        encoded = value.to_json(0)
                        current = json.loads(encoded) if encoded is not None else None
                        if current is not None and not isinstance(current, str):
                            raise RequestError("INVALID_RESULT", "Fullscreen identity must be a string or null")
                        self.fullscreen_changed(current)
                    except (GLib.Error, RequestError, ValueError) as error:
                        if not self.closed and identity == (self.load_serial, self.fullscreen_serial):
                            self.error("FULLSCREEN_FAILED", str(error))

                self.view.call_async_javascript_function(body, -1, None, None, None, None, reconciled, None)

            def enter_fullscreen(self, _view):
                self.reconcile_fullscreen(True)
                return True

            def leave_fullscreen(self, _view):
                self.reconcile_fullscreen(False)
                return True

            def fullscreen_completed(self, view, result, request):
                if self.closed:
                    return
                request_id, load_serial = request
                try:
                    value = view.call_async_javascript_function_finish(result)
                    if load_serial != self.load_serial:
                        raise RequestError("STALE_VIEW", "The browser page changed during fullscreen")
                    state = json.loads(value.to_json(0))
                    self.fullscreen_changed(state["fullscreenId"])
                    output({"id": request_id, "result": state})
                except (GLib.Error, RequestError, ValueError) as error:
                    self.error(error.code if isinstance(error, RequestError) else "FULLSCREEN_FAILED", str(error), request_id)
                self.complete()

            def ime_changed(self, popup_id=None):
                if popup_id != self.selected_popup_id:
                    return
                self.ime_dirty = True
                if self.ime_subscribed and not self.processing and self.ime_idle is None and not self.closed:
                    self.ime_idle = GLib.idle_add(self.ime_metadata)

            def ime_metadata(self):
                self.ime_idle = None
                if not self.ime_subscribed or self.closed or self.processing:
                    return False
                self.ime_dirty = False
                self.ime_serial += 1
                context = self.view_state(self.selected_popup_id).ime
                focused = context.focused
                purpose = context.get_input_purpose()
                surrounding = context.surrounding if focused and context.available else None
                target = self.target(self.selected_popup_id)
                output({"event": "ime", "generation": target["generation"], "target": target,
                        "serial": self.ime_serial, "afterRequest": self.after_request, "focused": focused,
                        "purpose": purpose.value_nick, "hints": int(context.get_input_hints()),
                        "surrounding": surrounding,
                        "caret": context.caret if focused else None, "preedit": context.preedit if focused else None})
                return False

            def apply_viewport(self, viewport, state=None):
                state = self if state is None else state
                identity = None if state is self else state.id
                scale = state.view.get_scale_factor()
                zoom = viewport.dpr / scale
                width, height = math.ceil(viewport.width * zoom), math.ceil(viewport.height * zoom)
                # Account for GTK's integer allocation, including monitors with GDK scale 2.
                if max(width * scale, height * scale) > MAX_DIMENSION or width * height * scale * scale * 4 > MAX_FRAME_BYTES:
                    raise RequestError("INVALID_PARAMS", "GTK allocation exceeds the frame limit")
                state.viewport = viewport
                self.ime_changed(identity)
                state.zoom = zoom
                state.serial += 1
                state.view.set_zoom_level(zoom)
                state.view.set_size_request(width, height)
                sizes = [self.view.get_size_request(), *(item.view.get_size_request() for item in self.popups.values())]
                allocation = (max(size[0] for size in sizes), max(size[1] for size in sizes))
                self.window.set_default_size(*allocation)
                self.window.resize(*allocation)
                if not self.window.get_visible():
                    self.window.show_all()
                state.dirty = True
                if identity == self.selected_popup_id:
                    self.presentation_serial += 1
                    self.outstanding = None
                self.emit_popups()
                state.view.queue_draw()

            def draw(self, _view, _context, popup_id=None):
                if self.closed or popup_id is not None and popup_id not in self.popups:
                    return False
                self.view_state(popup_id).dirty = True
                self.capture()
                return False

            def capture(self):
                if self.closed:
                    return
                state = self.view_state(self.selected_popup_id)
                ready = self.committed if state is self else state.ready
                if self.closed or not ready or not state.viewport or not state.dirty or self.snapshot_pending or self.outstanding is not None:
                    return
                state.dirty = False
                self.snapshot_pending = True
                state.view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.TRANSPARENT_BACKGROUND,
                                       None, self.captured, self.target(self.selected_popup_id))

            def captured(self, view, result, identity):
                self.snapshot_pending = False
                if self.closed:
                    return
                try:
                    surface = view.get_snapshot_finish(result)
                    if identity != self.target(self.selected_popup_id):
                        self.capture()
                        return
                    if surface.get_format() != cairo.FORMAT_ARGB32:
                        raise RequestError("FRAME_FORMAT", "WebKit returned a non-ARGB32 Cairo frame")
                    width, height, stride = surface.get_width(), surface.get_height(), surface.get_stride()
                    state = self.view_state(identity["popupId"])
                    scale = state.view.get_scale_factor()
                    expected = (math.ceil(state.viewport.width * state.zoom) * scale, math.ceil(state.viewport.height * state.zoom) * scale)
                    if (width, height) != expected:
                        state.dirty = True
                        state.view.queue_draw()
                        return
                    byte_length = stride * height
                    if max(width, height) > MAX_DIMENSION or byte_length > MAX_FRAME_BYTES:
                        raise RequestError("FRAME_TOO_LARGE", "WebKit frame exceeds the configured limit")
                    pixels = surface.get_data()
                    self.sequence += 1
                    self.outstanding = self.sequence
                    output({"event": "frame", "sequence": self.sequence, "generation": identity["generation"], "target": identity,
                            "width": width, "height": height, "stride": stride, "byteLength": byte_length}, pixels)
                except (GLib.Error, RequestError) as error:
                    code = error.code if isinstance(error, RequestError) else "SNAPSHOT_FAILED"
                    if identity["popupId"] is None:
                        self.error(code, str(error))
                    else:
                        self.popup_error(identity["popupId"], code, str(error))

            def trace_load(self, event, matches_pending):
                if not self.load_trace_remaining:
                    return
                self.load_trace_remaining -= 1
                pending = self.pending_load
                print(json.dumps({"loadEvent": event, "requestId": str(pending.request_id)[:80] if pending else None,
                                  "generation": pending.generation if pending else None, "committed": self.committed,
                                  "pendingCommitted": pending.committed if pending else None,
                                  "matchesPending": matches_pending}), file=sys.stderr, flush=True)

            def load_changed(self, _view, event):
                pending = self.pending_load
                matches_pending = pending is not None and self.view.get_uri() == pending.uri
                self.trace_load(event.value_nick, matches_pending)
                if event == WebKit2.LoadEvent.STARTED:
                    self.cancel_file_choosers(None)
                    self.cancel_option_menus(None)
                    self.cancel_color_choosers(None)
                    self.load_serial += 1
                    self.fullscreen_serial += 1
                    self.ime.invalidate()
                    self.emit_popups()
                elif event == WebKit2.LoadEvent.COMMITTED:
                    self.committed = pending is None or matches_pending
                    if matches_pending:
                        pending.committed = True
                    if self.fullscreen_id is not None:
                        self.reconcile_fullscreen(False)
                    self.dirty = True
                    self.capture()
                elif event == WebKit2.LoadEvent.FINISHED and matches_pending and pending.committed:
                    self.pending_load = None
                    output({"id": pending.request_id, "result": {"generation": pending.generation}})
                    self.complete()

            def load_failed(self, _view, _event, uri, error):
                pending = self.pending_load
                self.trace_load(f"failed:{error.code}", pending is not None and uri == pending.uri)
                if pending is not None and uri == pending.uri:
                    self.pending_load = None
                    self.error("LOAD_FAILED", str(error), pending.request_id)
                    self.complete()
                elif not error.matches(WebKit2.network_error_quark(), WebKit2.NetworkError.CANCELLED):
                    self.error("LOAD_FAILED", str(error))
                return False

            def process_terminated(self, _view, reason):
                if not self.closed:
                    self.committed = False
                    self.error("WEB_PROCESS_TERMINATED", str(reason))

            def modifiers(self, params):
                flags = Gdk.ModifierType(0)
                for key, flag in (("shift", Gdk.ModifierType.SHIFT_MASK), ("ctrl", Gdk.ModifierType.CONTROL_MASK),
                                  ("alt", Gdk.ModifierType.MOD1_MASK), ("meta", Gdk.ModifierType.META_MASK)):
                    if boolean(params, key):
                        flags |= flag
                return flags

            def position(self, event, params, state):
                event.window = state.view.get_window()
                event.send_event = True
                event.time = Gdk.CURRENT_TIME
                event.x, event.y = number(params, "x") * state.zoom, number(params, "y") * state.zoom
                event.x_root, event.y_root = event.x, event.y
                event.state = self.modifiers(params) | state.buttons
                event.set_device(self.pointer_device)

            def pointer(self, params, state):
                fields(params, {"phase", "x", "y", "button", "clickCount", "shift", "ctrl", "alt", "meta"})
                phase = params.get("phase")
                if phase not in ("down", "move", "up"):
                    raise RequestError("INVALID_PARAMS", "pointer phase must be down, move or up")
                button = params.get("button", "left")
                buttons = {"left": 1, "middle": 2, "right": 3, 1: 1, 2: 2, 3: 3}
                if isinstance(button, bool) or not isinstance(button, (str, int)) or button not in buttons:
                    raise RequestError("INVALID_PARAMS", "button must be left, middle, right, 1, 2 or 3")
                button = buttons[button]
                count = params.get("clickCount", 1)
                if isinstance(count, bool) or not isinstance(count, int) or count not in (1, 2, 3):
                    raise RequestError("INVALID_PARAMS", "clickCount must be 1, 2 or 3")
                kind = Gdk.EventType.MOTION_NOTIFY if phase == "move" else Gdk.EventType.BUTTON_PRESS if phase == "down" else Gdk.EventType.BUTTON_RELEASE
                if phase == "down" and count > 1:
                    kind = Gdk.EventType.DOUBLE_BUTTON_PRESS if count == 2 else Gdk.EventType.TRIPLE_BUTTON_PRESS
                event = Gdk.Event.new(kind)
                self.position(event, params, state)
                if phase != "move":
                    event.button = button
                handled = state.view.event(event)
                mask = {1: Gdk.ModifierType.BUTTON1_MASK, 2: Gdk.ModifierType.BUTTON2_MASK, 3: Gdk.ModifierType.BUTTON3_MASK}[button]
                if phase == "down":
                    state.buttons |= mask
                elif phase == "up":
                    state.buttons &= ~mask
                return {"handled": bool(handled)}

            def key(self, params, state):
                fields(params, {"phase", "key", "text", "shift", "ctrl", "alt", "meta"})
                phase, key = params.get("phase"), string(params, "key")
                if phase not in ("down", "up"):
                    raise RequestError("INVALID_PARAMS", "key phase must be down or up")
                flags = self.modifiers(params)
                text = params.get("text")
                if text is not None and not isinstance(text, str):
                    raise RequestError("INVALID_PARAMS", "text must be a string")
                if key == "Unidentified" and text is not None:
                    if flags & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.MOD1_MASK | Gdk.ModifierType.META_MASK):
                        raise RequestError("INVALID_PARAMS", "A text commit cannot have ctrl, alt or meta modifiers")
                    if phase == "down":
                        state.ime.emit("committed", text)
                    return {"handled": True}
                aliases = {"Enter": "Return", "enter": "Return", "backspace": "BackSpace", "Backspace": "BackSpace",
                           "escape": "Escape", "delete": "Delete", "tab": "Tab", "space": "space", " ": "space",
                           "ArrowLeft": "Left", "left": "Left", "ArrowRight": "Right", "right": "Right",
                           "ArrowUp": "Up", "up": "Up", "ArrowDown": "Down", "down": "Down", "home": "Home", "end": "End",
                           "pageup": "Page_Up", "PageUp": "Page_Up", "pagedown": "Page_Down", "PageDown": "Page_Down",
                           "Control": "Control_L", "control": "Control_L", "ctrl": "Control_L", "Alt": "Alt_L",
                           "alt": "Alt_L", "Shift": "Shift_L", "shift": "Shift_L", "Meta": "Meta_L", "meta": "Meta_L"}
                name = aliases.get(key, key)
                keyval = Gdk.unicode_to_keyval(ord(name)) if len(name) == 1 else Gdk.keyval_from_name(name)
                if not keyval or keyval == Gdk.KEY_VoidSymbol:
                    raise RequestError("INVALID_PARAMS", "Unknown key: " + key)
                character = chr(Gdk.keyval_to_unicode(keyval)) if Gdk.keyval_to_unicode(keyval) else ""
                if text and text != character and not (name == "Return" and text == "\n"):
                    if len(text) == 1 and len(name) == 1 and not flags & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.MOD1_MASK | Gdk.ModifierType.META_MASK):
                        keyval = Gdk.unicode_to_keyval(ord(text))
                    else:
                        raise RequestError("INVALID_PARAMS", "Use key Unidentified for a separate text commit")
                event = Gdk.Event.new(Gdk.EventType.KEY_PRESS if phase == "down" else Gdk.EventType.KEY_RELEASE)
                event.window = state.view.get_window()
                event.send_event = True
                event.time = Gdk.CURRENT_TIME
                event.keyval, event.state, event.group = keyval, flags, 0
                keymap = Gdk.Keymap.get_for_display(Gdk.Display.get_default()).get_entries_for_keyval(keyval)
                event.hardware_keycode = keymap.keys[0].keycode if keymap[0] and keymap.keys else 0
                character = chr(Gdk.keyval_to_unicode(keyval)) if Gdk.keyval_to_unicode(keyval) else ""
                event.string, event.length = character, len(character.encode())
                event.set_device(self.keyboard_device)
                return {"handled": bool(state.view.event(event))}

            def scroll(self, params, state):
                fields(params, {"x", "y", "deltaX", "deltaY", "shift", "ctrl", "alt", "meta"})
                delta_x, delta_y = number(params, "deltaX", 0), number(params, "deltaY", 0)
                event = Gdk.Event.new(Gdk.EventType.SCROLL)
                self.position(event, params, state)
                event.direction = Gdk.ScrollDirection.SMOOTH
                # GDK smooth deltas use wheel steps, whereas the public API uses CSS pixels.
                event.delta_x, event.delta_y = delta_x / 40, delta_y / 40
                return {"handled": bool(state.view.event(event))}

            def evaluated(self, view, result, request_id):
                if self.closed:
                    return
                try:
                    value = view.evaluate_javascript_finish(result)
                    encoded = value.to_json(0)
                    if encoded is None and not (value.is_null() or value.is_undefined()):
                        raise RequestError("INVALID_RESULT", "JavaScript result is not JSON serializable")
                    output({"id": request_id, "result": json.loads(encoded) if encoded is not None else None})
                except (GLib.Error, RequestError, ValueError) as error:
                    self.error(error.code if isinstance(error, RequestError) else "EVALUATION_FAILED", str(error), request_id)
                self.complete()

            def input_completed(self, view, result, request):
                if self.closed:
                    return
                request_id, response, target = request
                try:
                    view.send_message_to_page_finish(result)
                except GLib.Error as error:
                    # No extension handles this private roundtrip. Its documented
                    # UNHANDLED_MESSAGE response confirms WebProcess delivery.
                    if not error.matches(WebKit2.user_message_error_quark(), WebKit2.UserMessageError.MESSAGE):
                        self.error("INPUT_FAILED", str(error), request_id)
                        self.complete()
                        return
                output({"id": request_id, "result": response})
                self.complete()

            def screenshot(self, request_id, popup_id=None):
                state = self.view_state(popup_id)
                identity = self.view_identity(popup_id)

                def captured(view, result, _data):
                    if self.closed:
                        return
                    try:
                        surface = view.get_snapshot_finish(result)
                        if popup_id is not None and popup_id not in self.popups or identity != self.view_identity(popup_id):
                            raise RequestError("STALE_VIEW", "The browser viewport changed during the screenshot")
                        scale = state.view.get_scale_factor()
                        expected = (math.ceil(state.viewport.width * state.zoom) * scale, math.ceil(state.viewport.height * state.zoom) * scale)
                        if (surface.get_width(), surface.get_height()) != expected:
                            raise RequestError("STALE_VIEW", "The browser viewport has not finished resizing")
                        encoded = io.BytesIO()
                        surface.write_to_png(encoded)
                        data = base64.b64encode(encoded.getvalue()).decode("ascii")
                        if len(data) > MAX_FRAME_BYTES - 4096:
                            raise RequestError("SCREENSHOT_TOO_LARGE", "Encoded screenshot exceeds 64 MiB")
                        output({"id": request_id, "result": {"format": "png", "mimeType": "image/png", "data": data,
                                "width": surface.get_width(), "height": surface.get_height()}}, max_bytes=MAX_FRAME_BYTES)
                    except (GLib.Error, cairo.Error, RequestError) as error:
                        self.error(error.code if isinstance(error, RequestError) else "SCREENSHOT_FAILED", str(error), request_id)
                    self.complete()

                def capture_after_input():
                    if not self.closed:
                        state.view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.TRANSPARENT_BACKGROUND,
                                               None, captured, None)
                    return False

                GLib.idle_add(capture_after_input)

            def accept(self, request):
                if isinstance(request, dict) and request.get("method") in INPUT_METHODS and isinstance(request.get("params"), dict):
                    params = request["params"]
                    if "target" not in params:
                        try:
                            request = {**request, "params": {**params, "target": self.target(params.get("popupId"))}}
                        except RequestError as error:
                            self.error(error.code, str(error), request.get("id"))
                            return
                if isinstance(request, dict) and request.get("method") in ("frame_ack", "close", "dialog_list", "dialog_respond", "file_chooser_list", "file_chooser_select", "file_chooser_cancel", "option_menu_list", "option_menu_select", "option_menu_cancel", "color_chooser_list", "color_chooser_set", "color_chooser_finish", "color_chooser_cancel", "popup_list", "popup_select", "popup_close", "popup_resize"):
                    self.request(request, queued=False)
                    return
                if len(self.requests) + int(self.processing) >= MAX_QUEUED_REQUESTS:
                    request_id = request.get("id") if isinstance(request, dict) else None
                    output({"id": request_id if isinstance(request_id, (str, int)) and not isinstance(request_id, bool) else None,
                            "error": {"code": "BUSY", "message": "The browser already has 64 pending commands"}})
                    return
                self.requests.append(request)
                if not self.pump_scheduled:
                    self.pump()

            def pump(self):
                self.pump_scheduled = False
                if not self.closed and not self.processing and self.requests:
                    self.processing = True
                    request = self.requests.popleft()
                    request_id = request.get("id") if isinstance(request, dict) else None
                    self.processing_id = request_id if isinstance(request_id, (str, int)) and not isinstance(request_id, bool) else None
                    self.request(request, queued=True)
                return False

            def complete(self):
                self.processing = False
                if self.processing_id is not None:
                    self.after_request = self.processing_id
                    self.processing_id = None
                if self.ime_dirty:
                    self.ime_changed(self.selected_popup_id)
                if self.requests and not self.pump_scheduled:
                    self.pump_scheduled = True
                    GLib.idle_add(self.pump)

            def request(self, request, queued):
                request_id = request.get("id") if isinstance(request, dict) else None
                deferred = False
                try:
                    if not isinstance(request, dict) or request.keys() - {"id", "method", "params"}:
                        raise RequestError("INVALID_REQUEST", "Request must contain id, method and optional params")
                    if isinstance(request_id, bool) or not isinstance(request_id, (str, int)):
                        raise RequestError("INVALID_REQUEST", "id must be a string or integer")
                    method, params = request.get("method"), request.get("params", {})
                    if not isinstance(method, str):
                        raise RequestError("INVALID_REQUEST", "method must be a string")
                    if not isinstance(params, dict):
                        raise RequestError("INVALID_PARAMS", "params must be an object")
                    input_state = None
                    input_target = None
                    if method in INPUT_METHODS:
                        input_state = self.input_state(params)
                        input_target = params["target"]
                        params = {key: value for key, value in params.items() if key not in ("popupId", "target")}
                    if method == "load":
                        fields(params, {"html", "width", "height", "dpr", "generation"})
                        markup, viewport = string(params, "html"), Viewport.parse(params)
                        self.apply_viewport(viewport)
                        self.load_serial += 1
                        self.fullscreen_serial += 1
                        # Fragment-only changes can stay in the previous document on
                        # older WebKit. Distinct root-level paths keep origin and
                        # relative-resource resolution while forcing a new load.
                        uri = f"http://cutboard-native.localhost/cutboard-load-{self.serial}.html"
                        self.pending_load = PendingLoad(request_id, uri, viewport.generation)
                        self.committed = False
                        self.ime.invalidate()
                        self.buttons = Gdk.ModifierType(0)
                        self.trace_load("request", True)
                        self.cancel_file_choosers(None)
                        self.cancel_option_menus(None)
                        self.cancel_color_choosers(None)
                        self.view.load_html(markup, uri)
                        deferred = True
                        return
                    elif method == "resize":
                        fields(params, {"width", "height", "dpr", "generation"})
                        self.apply_viewport(Viewport.parse(params))
                        result = {"generation": self.viewport.generation}
                    elif method == "popup_list":
                        fields(params, set())
                        result = self.popup_state()
                    elif method == "popup_select":
                        fields(params, {"popupId"})
                        if "popupId" not in params:
                            raise RequestError("INVALID_PARAMS", "popupId is required and may be null")
                        result = self.select_popup(params["popupId"])
                    elif method == "popup_close":
                        fields(params, {"popupId"})
                        identity = string(params, "popupId")
                        self.popup(identity).view.try_close()
                        result = {"requested": True, "popupId": identity}
                    elif method == "popup_resize":
                        fields(params, {"width", "height", "dpr", "generation"})
                        viewport = Viewport.parse(params)
                        self.popup_viewport = viewport
                        for item in self.popups.values():
                            self.apply_viewport(viewport, item)
                        result = {"generation": viewport.generation}
                    elif method == "popup_inspect":
                        fields(params, {"popupId"})
                        item = self.popup(string(params, "popupId"))
                        record = item.record()
                        result = {"popupId": item.id, "title": record["title"], "uri": record["uri"], "ready": item.ready,
                                  "navigationSerial": item.navigation_serial, "viewport": {"width": item.viewport.width,
                                  "height": item.viewport.height, "dpr": item.viewport.dpr, "generation": item.viewport.generation}}
                    elif method == "popup_screenshot":
                        fields(params, {"popupId"})
                        item = self.popup(string(params, "popupId"))
                        if not item.ready:
                            raise RequestError("NOT_READY", "The popup is not presentable yet")
                        self.screenshot(request_id, item.id)
                        deferred = True
                        return
                    elif method == "evaluate":
                        fields(params, {"script"})
                        script = string(params, "script")
                        if not self.committed:
                            raise RequestError("NOT_READY", "The page has not committed yet")
                        self.view.evaluate_javascript(script, -1, None, None, None, self.evaluated, request_id)
                        deferred = True
                        return
                    elif method == "fullscreen":
                        fields(params, {"id", "enabled"})
                        target = string(params, "id")
                        if "enabled" not in params:
                            raise RequestError("INVALID_PARAMS", "enabled must be a boolean")
                        enabled = boolean(params, "enabled")
                        if not self.committed:
                            raise RequestError("NOT_READY", "The page has not committed yet")
                        body = "return await window.cutboardEmbeds.fullscreen(%s,%s)" % (json.dumps(target), "true" if enabled else "false")
                        self.view.call_async_javascript_function(body, -1, None, None, None, None,
                                                                 self.fullscreen_completed, (request_id, self.load_serial))
                        deferred = True
                        return
                    elif method == "download_list":
                        fields(params, set())
                        for transfer in self.downloads.values():
                            self.refresh_download(transfer)
                        result = {"downloads": [transfer.record() for transfer in self.downloads.values()]}
                    elif method == "dialog_list":
                        fields(params, set())
                        result = {"dialogs": [dialog.record() for dialog in self.dialogs.values()]}
                    elif method == "dialog_respond":
                        result = self.respond_dialog(params)
                    elif method == "file_chooser_list":
                        fields(params, set())
                        result = self.file_chooser_state()
                    elif method in ("file_chooser_select", "file_chooser_cancel"):
                        result = self.decide_file_chooser(params, method == "file_chooser_select")
                    elif method == "option_menu_list":
                        fields(params, set())
                        result = self.option_menu_state()
                    elif method in ("option_menu_select", "option_menu_cancel"):
                        result = self.decide_option_menu(params, method == "option_menu_select")
                    elif method == "color_chooser_list":
                        fields(params, set())
                        result = self.color_chooser_state()
                    elif method in ("color_chooser_set", "color_chooser_finish", "color_chooser_cancel"):
                        result = self.decide_color_chooser(params, method.removeprefix("color_chooser_"))
                    elif method == "audio":
                        fields(params, {"muted"})
                        if "muted" in params:
                            muted = boolean(params, "muted")
                            for view in [self.view, *(item.view for item in self.popups.values())]:
                                view.set_is_muted(muted)
                        result = self.audio_state()
                    elif method == "download_save":
                        result = self.save_download(params)
                    elif method == "download_cancel":
                        result = self.cancel_download(params)
                    elif method == "screenshot":
                        fields(params, set())
                        if not self.committed:
                            raise RequestError("NOT_READY", "The page has not committed yet")
                        self.screenshot(request_id)
                        deferred = True
                        return
                    elif method == "frame_ack":
                        fields(params, {"sequence"})
                        sequence = params.get("sequence")
                        if isinstance(sequence, bool) or not isinstance(sequence, int) or not 0 < sequence <= self.sequence:
                            raise RequestError("INVALID_PARAMS", "sequence must identify an emitted frame")
                        if sequence == self.outstanding:
                            self.outstanding = None
                        result = {}
                        output({"id": request_id, "result": result})
                        self.capture()
                        return
                    elif method == "focus":
                        fields(params, {"focused"})
                        focused = boolean(params, "focused")
                        if not focused:
                            input_state.buttons = Gdk.ModifierType(0)
                        self.window.set_focus(input_state.view if focused else None)
                        if focused:
                            input_state.view.grab_focus()
                        event = Gdk.Event.new(Gdk.EventType.FOCUS_CHANGE)
                        event.window, event.send_event, event.in_ = input_state.view.get_window(), True, focused
                        input_state.view.event(event)
                        result = {}
                    elif method == "ime_subscribe":
                        fields(params, {"enabled"})
                        if "enabled" not in params:
                            raise RequestError("INVALID_PARAMS", "enabled must be a boolean")
                        self.ime_subscribed = boolean(params, "enabled")
                        if self.ime_subscribed:
                            self.ime_changed(self.selected_popup_id)
                        elif self.ime_idle is not None:
                            GLib.source_remove(self.ime_idle)
                            self.ime_idle = None
                        result = {}
                    elif method == "ime":
                        self.ime_changed(self.selected_popup_id)
                        result = input_state.ime.compose(params)
                    elif method in ("pointer", "key", "scroll"):
                        result = getattr(self, method)(params, input_state)
                    elif method == "close":
                        fields(params, set())
                        output({"id": request_id, "result": {}})
                        self.close()
                        return
                    else:
                        raise RequestError("METHOD_NOT_FOUND", "Unknown browser method: " + method)
                    if method in ("pointer", "key", "scroll", "focus", "ime"):
                        # Preserve event order without executing JavaScript, which
                        # clears transient activation between pointer-down and click.
                        message = WebKit2.UserMessage.new("cutboard-native:input-barrier")
                        input_state.view.send_message_to_page(message, None, self.input_completed, (request_id, result, input_target))
                        deferred = True
                        return
                    output({"id": request_id, "result": result})
                except RequestError as error:
                    output({"id": request_id if isinstance(request_id, (str, int)) and not isinstance(request_id, bool) else None,
                            "error": {"code": error.code, "message": str(error)}})
                finally:
                    if queued and not deferred:
                        self.complete()

            def read(self, _fd, condition):
                try:
                    while True:
                        try:
                            data = os.read(sys.stdin.fileno(), 65536)
                        except BlockingIOError:
                            break
                        if not data:
                            self.close()
                            return False
                        self.input_buffer.extend(data)
                        while b"\n" in self.input_buffer:
                            line, _, remainder = self.input_buffer.partition(b"\n")
                            self.input_buffer = bytearray(remainder)
                            if len(line) > MAX_REQUEST_BYTES:
                                output({"id": None, "error": {"code": "INVALID_REQUEST", "message": "Request exceeds 32 MiB"}})
                                continue
                            try:
                                request = json.loads(line)
                            except (ValueError, UnicodeError) as error:
                                output({"id": None, "error": {"code": "INVALID_REQUEST", "message": str(error)}})
                                continue
                            self.accept(request)
                            if self.closed:
                                return False
                        if len(self.input_buffer) > MAX_REQUEST_BYTES:
                            self.error("INVALID_REQUEST", "Unterminated request exceeds 32 MiB")
                            self.close()
                            return False
                except (BrokenPipeError, OSError) as error:
                    print("Browser transport closed: " + str(error), file=sys.stderr)
                    self.close()
                    return False
                if condition & (GLib.IO_HUP | GLib.IO_ERR):
                    self.close()
                    return False
                return True

            def close(self):
                if self.closed:
                    return False
                self.closed = True
                for item in list(self.color_choosers.values()):
                    item.request.cancel()
                self.color_choosers = {}
                for item in list(self.option_menus.values()):
                    item.menu.close()
                self.option_menus = {}
                for item in list(self.file_choosers.values()):
                    item.request.cancel()
                self.file_choosers = {}
                dialogs = [*self.dialogs.values(), *self.dismissed_dialogs.values()]
                self.dialogs, self.dismissed_dialogs = {}, {}
                for dialog in dialogs:
                    self.settle_dialog(dialog)
                self.view.stop_loading()
                self.close_timeout = GLib.timeout_add(2000, self.finish_close)
                for transfer in list(self.live_downloads.values()):
                    if transfer.progress_source is not None:
                        GLib.source_remove(transfer.progress_source)
                        transfer.progress_source = None
                    if transfer.download is not None and transfer.status in ("requested", "in_progress"):
                        self.terminal_download(transfer, "cancelled")
                        transfer.download.cancel()
                if not self.live_downloads:
                    self.finish_close()
                return False

            def finish_close(self):
                if self.stopped:
                    return False
                self.stopped = True
                if self.close_timeout is not None:
                    GLib.source_remove(self.close_timeout)
                    self.close_timeout = None
                if self.live_downloads:
                    print("Browser shutdown timed out waiting for downloads; owned staging is retained", file=sys.stderr)
                self.view.terminate_web_process()
                self.window.destroy()
                Gtk.main_quit()
                return False

        host = Host()
        output({"event": "ready", "pid": os.getpid(), "backend": Gdk.Display.get_default().get_name(), "windowingSystem": "x11",
                "webkitVersion": ".".join(str(part) for part in (WebKit2.get_major_version(), WebKit2.get_minor_version(), WebKit2.get_micro_version())),
                "muted": host.view.get_is_muted()})
        Gtk.main()
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BrokenPipeError:
        sys.exit(0)
    except Exception as error:
        print("Browser host failed: " + str(error), file=sys.stderr)
        sys.exit(1)
