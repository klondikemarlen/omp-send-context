import Gio from "gi://Gio"
import GioUnix from "gi://GioUnix"
import GLib from "gi://GLib"

const INTERFACE = "io.github.klondikemarlen.OmpSendContext.Tern"
const OBJECT_PATH = "/io/github/klondikemarlen/OmpSendContext/Tern"
const SHELL_NAME = "org.gnome.Shell"
const BUS_INTERFACE = "org.freedesktop.DBus"
const REQUEST_TIMEOUT_MS = 1000
const INTROSPECTION = Gio.DBusNodeInfo.new_for_xml(`
<node>
  <interface name="${INTERFACE}">
    <method name="Focused">
      <arg name="daemon_socket" type="s" direction="out"/>
      <arg name="pane" type="s" direction="out"/>
    </method>
    <method name="Selection">
      <arg name="daemon_socket" type="s" direction="out"/>
      <arg name="pane" type="s" direction="out"/>
      <arg name="text" type="s" direction="out"/>
      <arg name="truncated" type="b" direction="out"/>
    </method>
    <signal name="Changed"/>
  </interface>
</node>`)

const daemonSocket = daemonSocketPath()
const busName = `${INTERFACE}.p${parentPid()}`
const connection = Gio.bus_get_sync(Gio.BusType.SESSION, null)
const input = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0 }) })
const loop = new GLib.MainLoop(null, false)
const pending = new Map()
let nextId = 0

connection.register_object(OBJECT_PATH, INTROSPECTION.interfaces[0], requestFromShell, null, null)
const ownerId = Gio.bus_own_name_on_connection(
  connection,
  busName,
  Gio.BusNameOwnerFlags.NONE,
  null,
  null
)
readWindowMessages()
loop.run()
Gio.bus_unown_name(ownerId)

function daemonSocketPath() {
  const configuredSocket = GLib.getenv("TERN_DAEMON_SOCKET")
  const runtimeDir = GLib.getenv("XDG_RUNTIME_DIR")
  const socket =
    configuredSocket || (runtimeDir && GLib.build_filenamev([runtimeDir, "tern", "daemon.sock"]))
  if (!socket?.startsWith("/")) throw new Error("Tern daemon socket must be an absolute path")

  return socket
}

function parentPid() {
  const [, status] = Gio.File.new_for_path("/proc/self/status").load_contents(null)
  const pid = new TextDecoder().decode(status).match(/^PPid:[ \t]+([1-9][0-9]*)$/m)?.[1]
  if (!pid) throw new Error("Tern window process ID is unavailable")

  return pid
}

function isShellSender(invocation) {
  try {
    const owner = connection.call_sync(
      BUS_INTERFACE,
      "/org/freedesktop/DBus",
      BUS_INTERFACE,
      "GetNameOwner",
      new GLib.Variant("(s)", [SHELL_NAME]),
      new GLib.VariantType("(s)"),
      Gio.DBusCallFlags.NONE,
      REQUEST_TIMEOUT_MS,
      null
    )
    return owner.deepUnpack()[0] === invocation.get_sender()
  } catch {
    return false
  }
}

function deny(invocation) {
  invocation.return_dbus_error(
    `${BUS_INTERFACE}.Error.AccessDenied`,
    "Only GNOME Shell may query Tern"
  )
}

function requestFromShell(
  _connection,
  _sender,
  _path,
  _interface,
  method,
  _parameters,
  invocation
) {
  if (!isShellSender(invocation)) return deny(invocation)

  const id = ++nextId
  const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REQUEST_TIMEOUT_MS, () => {
    pending.delete(id)
    invocation.return_dbus_error(`${BUS_INTERFACE}.Error.NoReply`, "Tern window did not answer")
    return GLib.SOURCE_REMOVE
  })
  pending.set(id, { method, invocation, timeoutId })
  print(JSON.stringify({ id, method }))
}

function readWindowMessages() {
  input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
    let message
    try {
      const [line] = stream.read_line_finish_utf8(result)
      if (line !== null) message = JSON.parse(line)
    } catch {
      // Never log the pipe contents, including on a protocol failure.
    }
    if (!message) {
      loop.quit()
      return
    }

    if (message.changed === true) {
      connection.emit_signal(null, OBJECT_PATH, INTERFACE, "Changed", null)
    } else {
      replyToShell(message)
    }
    readWindowMessages()
  })
}

function replyToShell({ id, pane, text, truncated }) {
  const request = pending.get(id)
  if (!request) return

  pending.delete(id)
  GLib.Source.remove(request.timeoutId)
  const { method, invocation } = request
  // Do not return data to a Shell connection that lost its well-known name.
  if (!isShellSender(invocation)) return deny(invocation)

  if (method === "Selection") {
    invocation.return_value(new GLib.Variant("(sssb)", [daemonSocket, pane, text, truncated]))
  } else {
    invocation.return_value(new GLib.Variant("(ss)", [daemonSocket, pane]))
  }
}
