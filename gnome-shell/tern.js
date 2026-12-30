import Gio from "gi://Gio"
import GLib from "gi://GLib"

import { createDesktopEnvelope } from "./context.js"

// The window plugin's tern/helper.js serves one Tern process, not the entire daemon.
const INTERFACE = "io.github.klondikemarlen.OmpSendContext.Tern"
const PATH = "/io/github/klondikemarlen/OmpSendContext/Tern"
const CALL_TIMEOUT_MS = 1500

Gio._promisify(Gio.DBusConnection.prototype, "call")
Gio._promisify(Gio.File.prototype, "replace_contents_bytes_async", "replace_contents_finish")

export class TernWindow {
  constructor(window) {
    this.window = window
    this.bus = Gio.DBus.session
    this.cancellable = new Gio.Cancellable()
    this.generation = 0
    this.pendingWrite = Promise.resolve()
    this.watch = Gio.bus_watch_name_on_connection(
      this.bus,
      `${INTERFACE}.p${window.get_pid()}`,
      Gio.BusNameWatcherFlags.NONE,
      (_bus, _name, owner) => this.connect(owner),
      () => this.disconnect()
    )
  }

  connect(owner) {
    this.owner = owner
    this.subscription = this.bus.signal_subscribe(
      owner,
      INTERFACE,
      "Changed",
      PATH,
      null,
      Gio.DBusSignalFlags.NONE,
      () => this.publishFocus()
    )
    this.publishFocus()
  }

  disconnect() {
    this.generation++
    this.owner = null
    if (this.subscription) this.bus.signal_unsubscribe(this.subscription)
    this.subscription = null
  }

  close() {
    Gio.bus_unwatch_name(this.watch)
    this.disconnect()
    this.cancellable.cancel()
  }

  async call(method, replyType) {
    const reply = await this.bus.call(
      this.owner,
      PATH,
      INTERFACE,
      method,
      null,
      new GLib.VariantType(replyType),
      Gio.DBusCallFlags.NO_AUTO_START,
      CALL_TIMEOUT_MS,
      this.cancellable
    )
    return reply.deepUnpack()
  }

  async publishFocus() {
    const generation = ++this.generation
    this.focusedPane = null
    const claimedAt = Date.now()
    const monotonicUs = GLib.get_monotonic_time()
    try {
      const [daemon, pane] = await this.call("Focused", "(ss)")
      if (!pane || !daemon || generation !== this.generation) return
      this.focusedPane = { daemon, pane }

      // Only the latest foreground event may replace the runtime record. OMP never
      // treats an existing record as startup activity (see omp/tern-focus.js).
      await this.pendingWrite
      if (generation !== this.generation) return
      const path = GLib.build_filenamev([GLib.get_user_runtime_dir(), "omp-tern-focus-v1.json"])
      const record = JSON.stringify({ daemon, pane, claimedAt, monotonicUs })
      this.pendingWrite = Gio.File.new_for_path(path)
        .replace_contents_bytes_async(
          GLib.Bytes.new(new TextEncoder().encode(record)),
          null,
          false,
          Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
          this.cancellable
        )
        .catch(() => {
          if (generation === this.generation) {
            console.error("OMP Send Context: Tern focus write failed")
          }
        })
    } catch {
      if (generation === this.generation) console.error("OMP Send Context: Tern focus unavailable")
    }
  }

  async sendSelection(bridge, application, isCurrent) {
    if (!this.owner) throw new Error("Enable the Send Context plugin in Tern.")

    const source = this.focusedPane
    if (!source) throw new Error("Focus a local Tern pane first.")

    const generation = this.generation
    const current = () => generation === this.generation && isCurrent()
    const state = await bridge.readState()
    if (!current()) return false
    if (!state.instanceId || !state.claimedAt) throw new Error("Focus an OMP console first.")

    let selection
    try {
      selection = await this.call("Selection", "(sssb)")
    } catch {
      throw new Error("Could not read the Tern selection.")
    }
    if (!current()) return false
    const [daemon, pane, text, truncated] = selection
    if (daemon !== source.daemon || pane !== source.pane) {
      throw new Error("Tern focus changed. Select the text again.")
    }
    if (!text.trim()) throw new Error("Select text in the focused Tern pane.")

    const envelope = createDesktopEnvelope({
      application,
      windowTitle: this.window.get_title(),
      selectionText: text,
      truncated,
    })
    await bridge.send(state, envelope, { requireSelected: true })
    return current()
  }
}
