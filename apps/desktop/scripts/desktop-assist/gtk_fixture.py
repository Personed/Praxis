"""Only run this test inside a fresh xvfb-run and dbus-run-session."""
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path
from unittest.mock import patch

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

if len(sys.argv) > 1:
    # A separate GTK process with a real accessibility tree.
    GLib.set_prgname("praxis-fixture")
    window = Gtk.Window(title=sys.argv[1])
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    window.add(box)
    button = Gtk.Button(label="Save changes")
    button.connect("clicked", lambda _: print("saved", flush=True))
    box.add(button)
    disabled = Gtk.Button(label="Disabled")
    disabled.set_sensitive(False)
    box.add(disabled)
    for _ in range(2):
        box.add(Gtk.Button(label="Duplicate"))
    field = Gtk.Entry()
    field.set_visibility(False)
    field.set_text("private-fixture")
    box.add(field)
    window.show_all()
    Gtk.main()
    sys.exit()

import importlib.util

native = Path(__file__).resolve().parents[2] / "src/main/desktop-assist/linux.py"
spec = importlib.util.spec_from_file_location("desktop_linux", native)
driver = importlib.util.module_from_spec(spec)
os.environ.update(PRAXIS_HOST_PID=str(os.getpid()), PRAXIS_LANG="en")
spec.loader.exec_module(driver)
title = "Test-" + uuid.uuid4().hex[:10]
process = subprocess.Popen([sys.executable, "-I", __file__, title],
                           stdout=subprocess.PIPE, text=True)
try:
    for _ in range(60):
        window = next((w for w in driver.windows() if w[2] == process.pid and title in w[0]), None)
        if window:
            break
        time.sleep(0.15)
    assert window, "The GTK window never appeared on the accessibility bus"
    rows = driver.controls(window)
    assert "Save changes" in [row[0] for row in rows]
    assert "Disabled" not in [row[0] for row in rows]
    assert "private-fixture" not in str(rows)
    with patch("builtins.input", return_value="1"), patch.object(driver, "emit") as sent:
        target = driver.choose(rows)
        sent.assert_called_once_with(items=["Save changes"])
    # Confine every operation to this process's private fixture. Exercise the
    # real native dialog's response handling without moving the user's pointer.
    def choose_fixture(options):
        for item in (window, target):
            if item in options:
                return item
        raise AssertionError("Fixture was replaced")

    def respond(answer):
        def handle(dialog):
            GLib.idle_add(dialog.response, answer)
            return Gtk.Dialog.run(dialog)
        return handle

    with patch.object(driver, "choose", choose_fixture):
        with patch.object(Gtk.MessageDialog, "run", respond(Gtk.ResponseType.CANCEL)):
            assert driver.run() == "cancelled"
        with patch.object(Gtk.MessageDialog, "run", respond(Gtk.ResponseType.ACCEPT)):
            assert driver.run() == "activated"
    assert process.stdout.readline().strip() == "saved"
    print("GTK / AT-SPI interaction passed")
finally:
    process.terminate()
    process.wait(timeout=5)
