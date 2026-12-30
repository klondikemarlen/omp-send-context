import Gio from "gi://Gio"
import GLib from "gi://GLib"

import { OmpBridgeClient } from "../../gnome-shell/bridge.js"
import { TernWindow } from "../../gnome-shell/tern.js"

const [helperPath, action] = ARGV
const pid = new Gio.Credentials().get_unix_pid()
const bus = Gio.DBus.session
bus.call_sync(
  "org.freedesktop.DBus",
  "/org/freedesktop/DBus",
  "org.freedesktop.DBus",
  "RequestName",
  new GLib.Variant("(su)", ["org.gnome.Shell", 4]),
  null,
  Gio.DBusCallFlags.NONE,
  1000,
  null
)

const helper = Gio.Subprocess.new(
  ["gjs", "-m", helperPath],
  Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE
)
const requests = new Gio.DataInputStream({ base_stream: helper.get_stdout_pipe() })
const input = helper.get_stdin_pipe()
const bridge = new OmpBridgeClient()
const window = new TernWindow({ get_pid: () => pid, get_title: () => "Test terminal" })
const path = GLib.build_filenamev([GLib.get_user_runtime_dir(), "omp-tern-focus-v1.json"])
const file = Gio.File.new_for_path(path)
const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null)
const published = new Promise((resolve) => {
  monitor.connect("changed", () => {
    if (file.query_exists(null)) resolve()
  })
})

try {
  await answer("Focused", { pane: "71" })
  await published
  let focused = true
  const sending = window.sendSelection(bridge, "so.stencil.tern.desktop", () => focused)
  if (action !== "no-target") {
    await answer("Selection", {
      pane: action === "changed-pane" ? "72" : "71",
      text: action === "empty" ? "" : "selected λ",
      truncated: true,
    })
    if (action === "lost-focus") focused = false
  }
  try {
    print(JSON.stringify({ delivered: await sending }))
  } catch (error) {
    print(JSON.stringify({ error: error.message }))
  }
} finally {
  monitor.cancel()
  window.close()
  bridge.close()
  input.close(null)
}

async function answer(method, fields) {
  const line = await new Promise((resolve, reject) => {
    requests.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
      try {
        resolve(stream.read_line_finish_utf8(result)[0])
      } catch (error) {
        reject(error)
      }
    })
  })
  const request = JSON.parse(line)
  if (request.method !== method) throw new Error(`Unexpected request: ${request.method}`)
  const reply = JSON.stringify({ id: request.id, ...fields })
  input.write_all(new TextEncoder().encode(`${reply}\n`), null)
}
