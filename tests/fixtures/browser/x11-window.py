"""Read only X11 attributes of mapped windows owned by the supplied fixture PID."""
import ctypes as c
import json
import sys

x11 = c.CDLL("libX11.so.6")
shape = c.CDLL("libXext.so.6")
pointer = c.c_void_p
window = c.c_ulong


class Attributes(c.Structure):
    _fields_ = [("x", c.c_int), ("y", c.c_int), ("width", c.c_int), ("height", c.c_int),
                ("border", c.c_int), ("depth", c.c_int), ("visual", pointer), ("root", window),
                ("window_class", c.c_int), ("bit_gravity", c.c_int), ("win_gravity", c.c_int),
                ("backing_store", c.c_int), ("backing_planes", c.c_ulong), ("backing_pixel", c.c_ulong),
                ("save_under", c.c_int), ("colormap", c.c_ulong), ("map_installed", c.c_int),
                ("map_state", c.c_int), ("all_event_masks", c.c_long), ("your_event_mask", c.c_long),
                ("do_not_propagate_mask", c.c_long), ("override_redirect", c.c_int), ("screen", pointer)]


x11.XOpenDisplay.argtypes = [c.c_char_p]
x11.XOpenDisplay.restype = pointer
x11.XDefaultRootWindow.argtypes = [pointer]
x11.XDefaultRootWindow.restype = window
x11.XQueryTree.argtypes = [pointer, window, c.POINTER(window), c.POINTER(window), c.POINTER(c.POINTER(window)), c.POINTER(c.c_uint)]
x11.XInternAtom.argtypes = [pointer, c.c_char_p, c.c_int]
x11.XInternAtom.restype = c.c_ulong
x11.XGetWindowProperty.argtypes = [pointer, window, c.c_ulong, c.c_long, c.c_long, c.c_int, c.c_ulong,
                                  c.POINTER(c.c_ulong), c.POINTER(c.c_int), c.POINTER(c.c_ulong),
                                  c.POINTER(c.c_ulong), c.POINTER(pointer)]
x11.XGetWindowAttributes.argtypes = [pointer, window, c.POINTER(Attributes)]
x11.XGetInputFocus.argtypes = [pointer, c.POINTER(window), c.POINTER(c.c_int)]
x11.XFree.argtypes = [pointer]
x11.XCloseDisplay.argtypes = [pointer]
shape.XShapeGetRectangles.argtypes = [pointer, window, c.c_int, c.POINTER(c.c_int), c.POINTER(c.c_int)]
shape.XShapeGetRectangles.restype = pointer

display = x11.XOpenDisplay(None)
if not display:
    raise RuntimeError("The fixture X11 display is unavailable")
pid_atom = x11.XInternAtom(display, b"_NET_WM_PID", 0)
opacity_atom = x11.XInternAtom(display, b"_NET_WM_WINDOW_OPACITY", 0)
focus, revert = window(), c.c_int()
x11.XGetInputFocus(display, c.byref(focus), c.byref(revert))


def cardinal(target, atom):
    actual_type, count, remaining = c.c_ulong(), c.c_ulong(), c.c_ulong()
    actual_format, data = c.c_int(), pointer()
    x11.XGetWindowProperty(display, target, atom, 0, 1, 0, 0, c.byref(actual_type),
                           c.byref(actual_format), c.byref(count), c.byref(remaining), c.byref(data))
    value = c.cast(data, c.POINTER(c.c_ulong))[0] if data and count.value else None
    if data:
        x11.XFree(data)
    return value


try:
    root, parent, children, count = window(), window(), c.POINTER(window)(), c.c_uint()
    x11.XQueryTree(display, x11.XDefaultRootWindow(display), c.byref(root), c.byref(parent), c.byref(children), c.byref(count))
    results = []
    for index in range(count.value):
        target = children[index]
        if cardinal(target, pid_atom) != int(sys.argv[1]):
            continue
        attributes = Attributes()
        x11.XGetWindowAttributes(display, target, c.byref(attributes))
        if attributes.map_state != 2:
            continue
        rectangles, ordering = c.c_int(), c.c_int()
        region = shape.XShapeGetRectangles(display, target, 2, c.byref(rectangles), c.byref(ordering))
        if region:
            x11.XFree(region)
        results.append({"width": attributes.width, "height": attributes.height, "overrideRedirect": bool(attributes.override_redirect),
                        "inputRectangles": rectangles.value, "focused": focus.value == target, "opacity": cardinal(target, opacity_atom)})
    if children:
        x11.XFree(children)
    print(json.dumps(results))
finally:
    x11.XCloseDisplay(display)
