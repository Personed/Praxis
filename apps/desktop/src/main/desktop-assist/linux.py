"""One AT-SPI session. Only two numeric choices are accepted on stdin."""
import os
import sys
import json
import unicodedata
from collections import deque
from gi.repository import Gio, GLib

ACCESS = "org.a11y.atspi.Accessible"
ACTION = "org.a11y.atspi.Action"
ROOT = ("org.a11y.atspi.Registry", "/org/a11y/atspi/accessible/root")
# Stable AT-SPI role/state numbers. No text, value, selection or clipboard reads.
WINDOWS = {16, 23, 69}
CONTROLS = {7, 35, 43, 44, 62, 88, 130}
INPUTS = {11, 40, 51, 52, 61, 79}
HIDDEN = sum(1 << i for i in (6, 7, 15, 27))
TOGGLE = sum(1 << i for i in (4, 10, 20, 23))
VISIBLE = (1 << 25) | (1 << 30)
ENABLED = (1 << 8) | (1 << 24)
PT = os.environ["PRAXIS_LANG"] == "pt-BR"
parent = os.getppid()


def emit(**data):
    print(json.dumps(data), flush=True)


def choose(records):
    # Do not ask a user to distinguish lookalike actions by number alone.
    labels = [r[0] for r in records]
    unique = [r for r in records if labels.count(r[0]) == 1][:48]
    emit(items=[r[0] for r in unique])
    if not unique:
        sys.exit()
    index = int(input())
    if not 1 <= index <= len(unique):
        sys.exit()
    return unique[index - 1]


def call(ref, method, args=None, interface=ACCESS):
    # On a fresh graphical session the registry is D-Bus activated on first use.
    flags = Gio.DBusCallFlags.NONE if ref == ROOT else Gio.DBusCallFlags.NO_AUTO_START
    result = bus.call_sync(*ref, interface, method, args, None, flags,
                           2000 if ref == ROOT else 250, None)
    return result.unpack()[0]


def name(ref):
    value = call(ref, "Get", GLib.Variant("(ss)", (ACCESS, "Name")),
                 "org.freedesktop.DBus.Properties").strip()
    if 0 < len(value) <= 96 and all(unicodedata.category(c) not in ("Cc", "Cf") for c in value):
        return value
    return ""


def children(ref):
    # Never follow an application's reference into a different bus owner.
    return [r for r in call(ref, "GetChildren")[:256] if r[0] == ref[0]]


def visible(ref):
    bits = call(ref, "GetState")[0]
    return bits if bits & VISIBLE == VISIBLE and not bits & HIDDEN else 0


def windows():
    results = []
    for app in call(ROOT, "GetChildren")[:80]:
        try:
            if not app[0].startswith(":"):
                continue
            pid = call(("org.freedesktop.DBus", "/org/freedesktop/DBus"),
                       "GetConnectionUnixProcessID", GLib.Variant("(s)", (app[0],)),
                       "org.freedesktop.DBus")
            if pid in (parent, os.getpid(), int(os.environ["PRAXIS_HOST_PID"])):
                continue
            title = name(app)
            if not title or title.casefold() in ("modus", "praxis", "webkitwebprocess"):
                continue
            for ref in children(app):
                if call(ref, "GetRole") in WINDOWS and visible(ref):
                    caption = name(ref)
                    if caption:
                        results.append((title + " — " + caption, ref, pid))
        except GLib.Error:
            continue
    return results


def controls(window):
    results = []
    queue = deque([window[1]])
    seen = set()
    while queue and len(seen) < 400:
        ref = queue.popleft()
        if ref in seen:
            continue
        seen.add(ref)
        try:
            role = call(ref, "GetRole")
            if role in INPUTS:
                continue
            state = visible(ref)
            if role in CONTROLS:
                if state & ENABLED != ENABLED:
                    continue
                actions = call(ref, "GetActions", interface=ACTION)
                if not actions or actions[0][0].lower() not in ("click", "press", "activate", "toggle"):
                    continue
                label = name(ref)
                if label:
                    # Bind to the object's unique owner/path, action and meaningful toggle state.
                    results.append((label, ref, role, actions[0][0], state & TOGGLE))
            elif state:
                queue.extend(children(ref))
        except GLib.Error:
            continue
    return results


def confirm(window, target):
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk
    dialog = Gtk.MessageDialog(text="Ativar este controle?" if PT else "Activate this control?",
                               message_type=Gtk.MessageType.QUESTION, modal=True)
    dialog.set_title("Praxis")
    dialog.format_secondary_text(window[0] + "\n\n" + target[0])
    dialog.add_button("Cancelar" if PT else "Cancel", Gtk.ResponseType.CANCEL)
    dialog.add_button("Ativar" if PT else "Activate", Gtk.ResponseType.ACCEPT)
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    result = dialog.run()
    dialog.destroy()
    return result == Gtk.ResponseType.ACCEPT


def run():
    window = choose(windows())
    target = choose(controls(window) if window in windows() else [])
    if not confirm(window, target):
        return "cancelled"
    if window not in windows():
        return "changed"
    matches = [r for r in controls(window) if r[0] == target[0]]
    if matches != [target] or parent != os.getppid():
        return "changed"
    try:
        ok = call(target[1], "DoAction", GLib.Variant("(i)", (0,)), ACTION)
        return "activated" if ok else "uncertain"
    except GLib.Error:
        return "uncertain"


session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
address = session.call_sync("org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
                            None, None, Gio.DBusCallFlags.NONE, 2000, None).unpack()[0]
flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
if __name__ == "__main__":
    emit(kind=run())
