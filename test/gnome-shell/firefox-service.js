import Gio from "gi://Gio"
import GLib from "gi://GLib"

const FIREFOX_PATH = "/io/github/klondikemarlen/OmpSendContext/Firefox"
const FIREFOX_INTERFACE = "io.github.klondikemarlen.OmpSendContext.Firefox"
const SESSION_BUS_NAME = "org.freedesktop.DBus"
const SESSION_BUS_PATH = "/org/freedesktop/DBus"
const INTERFACE_XML = `<node>
  <interface name="${FIREFOX_INTERFACE}">
    <method name="Prepare">
      <arg type="s" direction="in"/>
      <arg type="b" direction="out"/>
    </method>
    <method name="Commit">
      <arg type="s" direction="in"/>
      <arg type="b" direction="out"/>
    </method>
  </interface>
</node>`

export function startFirefoxService(pid, onCall) {
  const serviceName = `${FIREFOX_INTERFACE}.p${pid}`
  const connection = Gio.DBusConnection.new_for_address_sync(
    GLib.getenv("DBUS_SESSION_BUS_ADDRESS"),
    Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
    null,
    null
  )
  const exported = Gio.DBusExportedObject.wrapJSObject(INTERFACE_XML, {
    PrepareAsync([id], invocation) {
      onCall("Prepare", id, invocation)
    },
    CommitAsync([id], invocation) {
      onCall("Commit", id, invocation)
    },
  })
  exported.export(connection, FIREFOX_PATH)
  const reply = connection.call_sync(
    SESSION_BUS_NAME,
    SESSION_BUS_PATH,
    SESSION_BUS_NAME,
    "RequestName",
    new GLib.Variant("(su)", [serviceName, 4]),
    null,
    Gio.DBusCallFlags.NO_AUTO_START,
    2500,
    null
  )
  if (reply.deepUnpack()[0] !== 1) {
    throw new Error(`Could not acquire the isolated fixture name ${serviceName}`)
  }

  return {
    releaseName() {
      connection.call_sync(
        SESSION_BUS_NAME,
        SESSION_BUS_PATH,
        SESSION_BUS_NAME,
        "ReleaseName",
        new GLib.Variant("(s)", [serviceName]),
        null,
        Gio.DBusCallFlags.NO_AUTO_START,
        2500,
        null
      )
    },
    close() {
      exported.unexport()
      connection.close_sync(null)
    },
  }
}
