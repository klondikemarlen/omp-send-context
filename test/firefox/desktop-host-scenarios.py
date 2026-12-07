"""Drive real D-Bus calls and emulate Firefox's framed native port on a private bus."""

import json
import os
import select
import struct
import subprocess
import sys
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor

from gi.repository import Gio, GLib


HOST = sys.argv.pop(1)
INTERFACE = "io.github.klondikemarlen.OmpSendContext.Firefox"
OBJECT_PATH = "/io/github/klondikemarlen/OmpSendContext/Firefox"
SHELL = "org.gnome.Shell"
DBUS = "org.freedesktop.DBus"
LENGTH = struct.Struct("=I")


def call(bus, name, path, interface, method, signature, values, result_signature):
    return bus.call_sync(
        name, path, interface, method, GLib.Variant(signature, values),
        GLib.VariantType.new(result_signature), Gio.DBusCallFlags.NO_AUTO_START, 3500, None,
    ).unpack()


def call_db(bus, method, signature, values, result_signature):
    return call(bus, DBUS, "/org/freedesktop/DBus", DBUS, method, signature, values, result_signature)


def frame(value):
    payload = json.dumps(value).encode("utf-8")
    return LENGTH.pack(len(payload)) + payload


def request_id():
    return str(uuid.uuid4())


class DesktopHostScenarios(unittest.TestCase):
    def connect_peer(self):
        connection = Gio.DBusConnection.new_for_address_sync(
            os.environ["DBUS_SESSION_BUS_ADDRESS"],
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            None, None,
        )
        self.addCleanup(connection.close_sync, None)
        return connection

    def setUp(self):
        self.shell = self.connect_peer()
        self.peer = self.connect_peer()
        self.assertEqual(call_db(self.shell, "RequestName", "(su)", (SHELL, 4), "(u)"), (1,))
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(self.executor.shutdown)
        self.host = subprocess.Popen([HOST], stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        self.addCleanup(self.close_host)
        self.name = f"{INTERFACE}.p{self.host.pid}"
        deadline = time.monotonic() + 2
        while not self.name_is_owned():
            if time.monotonic() >= deadline or self.host.poll() is not None:
                self.fail("The desktop connector did not register its per-port D-Bus name.")
            time.sleep(0.01)
        (self.owner,) = call_db(self.peer, "GetNameOwner", "(s)", (self.name,), "(s)")

    def close_host(self):
        if self.host.poll() is None:
            self.host.kill()
        self.host.wait(timeout=2)
        self.host.stdin.close()
        self.host.stdout.close()

    def name_is_owned(self):
        (owned,) = call_db(self.peer, "NameHasOwner", "(s)", (self.name,), "(b)")
        return owned

    def call_host(self, bus, method, identifier):
        (accepted,) = call(bus, self.owner, OBJECT_PATH, INTERFACE, method, "(s)", (identifier,), "(b)")
        return accepted

    def read_exact(self, size):
        payload = bytearray()
        deadline = time.monotonic() + 1
        while len(payload) < size:
            ready, _, _ = select.select([self.host.stdout], [], [], max(0, deadline - time.monotonic()))
            self.assertTrue(ready, "The browser did not receive a native message.")
            chunk = self.host.stdout.read(size - len(payload))
            self.assertTrue(chunk, "The native port closed mid-frame.")
            payload.extend(chunk)
        return payload

    def begin(self, method, identifier):
        call_result = self.executor.submit(self.call_host, self.shell, method, identifier)
        (length,) = LENGTH.unpack(self.read_exact(LENGTH.size))
        self.assertLessEqual(length, 1024)
        self.assertEqual(json.loads(self.read_exact(length)), {"type": method.lower(), "id": identifier})
        return call_result

    def reply(self, reply_type, identifier, ok):
        self.host.stdin.write(frame({"type": reply_type, "id": identifier, "ok": ok}))

    def assert_no_browser_message(self):
        ready, _, _ = select.select([self.host.stdout], [], [], 0.03)
        self.assertFalse(ready, "A rejected request was sent to Firefox.")

    def assert_host_exited(self, code):
        self.assertEqual(self.host.wait(timeout=1), code)
        self.assertEqual(self.host.stdout.read(), b"", "The native request was retried.")
        self.assertFalse(self.name_is_owned())

    def test_only_current_shell_owner_may_call_and_only_preparing_owner_may_commit(self):
        identifier = request_id()
        with self.assertRaisesRegex(GLib.Error, "org.freedesktop.DBus.Error.AccessDenied"):
            self.call_host(self.peer, "Prepare", identifier)

        prepared = self.begin("Prepare", identifier)
        self.reply("prepared", identifier, True)
        self.assertTrue(prepared.result(timeout=1))

        call_db(self.shell, "ReleaseName", "(s)", (SHELL,), "(u)")
        self.assertEqual(call_db(self.peer, "RequestName", "(su)", (SHELL, 4), "(u)"), (1,))
        with self.assertRaisesRegex(GLib.Error, "org.freedesktop.DBus.Error.AccessDenied"):
            self.call_host(self.shell, "Commit", identifier)
        self.assertFalse(self.call_host(self.peer, "Commit", identifier))
        self.assert_no_browser_message()

    def test_matching_split_frame_completes_prepare_and_commit_is_forwarded_once(self):
        identifier = request_id()
        self.assertFalse(self.call_host(self.shell, "Commit", identifier))
        prepared = self.begin("Prepare", identifier)
        self.assertFalse(self.call_host(self.shell, "Prepare", request_id()))
        self.assertFalse(self.call_host(self.shell, "Commit", identifier))
        self.assert_no_browser_message()

        self.reply("committed", identifier, False)
        self.reply("prepared", request_id(), False)
        self.reply("prepared", identifier, 0)
        reply = frame({"type": "prepared", "id": identifier, "ok": True})
        self.host.stdin.write(reply[:2])
        self.assertFalse(self.call_host(self.shell, "Commit", identifier))
        self.host.stdin.write(reply[2:])
        self.assertTrue(prepared.result(timeout=1))

        committed = self.begin("Commit", identifier)
        self.reply("committed", identifier, True)
        self.assertTrue(committed.result(timeout=1))
        self.assertFalse(self.call_host(self.shell, "Commit", identifier))
        self.assertFalse(self.call_host(self.shell, "Prepare", identifier))
        self.assert_no_browser_message()

    def test_browser_declines_prepare_with_false_without_replay(self):
        declined_capture = request_id()
        prepared = self.begin("Prepare", declined_capture)
        self.reply("prepared", declined_capture, False)
        self.assertFalse(prepared.result(timeout=1))
        self.assertFalse(self.call_host(self.shell, "Commit", declined_capture))
        self.assert_no_browser_message()

    def test_matching_browser_refusal_returns_declined_error_without_replay(self):
        declined_delivery = request_id()
        prepared = self.begin("Prepare", declined_delivery)
        self.reply("prepared", declined_delivery, True)
        self.assertTrue(prepared.result(timeout=1))
        committed = self.begin("Commit", declined_delivery)
        self.reply("committed", declined_delivery, False)
        with self.assertRaises(GLib.Error) as raised:
            committed.result(timeout=1)
        self.assertEqual(
            Gio.DBusError.get_remote_error(raised.exception),
            "io.github.klondikemarlen.OmpSendContext.Firefox.Declined",
        )
        self.assertFalse(self.call_host(self.shell, "Commit", declined_delivery))
        self.assertFalse(self.call_host(self.shell, "Prepare", declined_delivery))
        self.assert_no_browser_message()

    def test_commit_without_matching_boolean_reply_times_out_without_retry(self):
        identifier = request_id()
        prepared = self.begin("Prepare", identifier)
        self.reply("prepared", identifier, True)
        self.assertTrue(prepared.result(timeout=1))

        started = time.monotonic()
        pending = self.begin("Commit", identifier)
        self.reply("committed", request_id(), False)
        self.reply("prepared", identifier, False)
        self.reply("committed", identifier, 0)
        self.assertFalse(pending.result(timeout=3))
        self.assertGreaterEqual(time.monotonic() - started, 1.8)
        self.assert_host_exited(1)

    def test_eof_mid_commit_reply_leaves_delivery_unknown_without_retry(self):
        identifier = request_id()
        prepared = self.begin("Prepare", identifier)
        self.reply("prepared", identifier, True)
        self.assertTrue(prepared.result(timeout=1))

        committed = self.begin("Commit", identifier)
        self.host.stdin.write(frame({"type": "committed", "id": identifier, "ok": False})[:9])
        self.host.stdin.close()
        self.assertFalse(committed.result(timeout=1))
        self.assert_host_exited(0)

    def test_oversized_frame_fails_pending_prepare_and_unregisters_the_connector(self):
        prepared = self.begin("Prepare", request_id())
        self.host.stdin.write(LENGTH.pack(0xFFFFFFFF))
        self.assertFalse(prepared.result(timeout=1))
        self.assert_host_exited(1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
