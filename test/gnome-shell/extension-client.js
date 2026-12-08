import Gio from "gi://Gio"
import GLib from "gi://GLib"
import { OmpBridgeClient } from "../../gnome-shell/bridge.js"
import { createEnvelope, isPtyxisApplication } from "../../gnome-shell/context.js"
import { handoffFirefoxContext, isFirefoxApplication } from "../../gnome-shell/firefox.js"
import { SelectionCapture } from "../../gnome-shell/selection.js"
import { sendDesktopSelection } from "../../gnome-shell/send-desktop-selection.js"
import { startFirefoxService } from "./firefox-service.js"

const DESKTOP_ACCELERATOR = "<Ctrl><Shift>j"
const action = ARGV[0]
const [, extensionSourceBytes] = GLib.file_get_contents(ARGV[1])
const extensionSource = new TextDecoder().decode(extensionSourceBytes)
const createExtension = Function(
  "global",
  "Gio",
  "console",
  "Meta",
  "Shell",
  "St",
  "Main",
  "Extension",
  "OmpBridgeClient",
  "createEnvelope",
  "isPtyxisApplication",
  "handoffFirefoxContext",
  "isFirefoxApplication",
  "SelectionCapture",
  "sendDesktopSelection",
  `${extensionSource
    .replace(/^import .*$/gm, "")
    .replace("export default class", "class")}\nreturn OmpSendContextExtension`
)

const notifications = []
const loggedErrors = []
const extensionConsole = {
  error: (...values) => loggedErrors.push(values.join(" ")),
}
let keybinding
const browserWindow = JSON.parse(ARGV[2] ?? "null")
const desktopCalls = []
let clipboardReads = 0
const Meta = {
  KeyBindingFlags: { IGNORE_AUTOREPEAT: 1 },
  KeyBindingAction: { NONE: 0 },
}
const Shell = {
  ActionMode: { NORMAL: 1 },
  WindowTracker: {
    get_default: () => ({
      get_window_app: (window) => window.desktopApp,
    }),
  },
}
const St = {
  ClipboardType: { PRIMARY: "primary" },
  Clipboard: {
    get_default: () => ({
      get_text: (_type, callback) => {
        clipboardReads += 1
        callback(null, "selected terminal text")
      },
    }),
  },
}
const Main = {
  sessionMode: { ...createSignals(), isLocked: false, isGreeter: false },
  wm: {
    addKeybinding(name, settings, _flags, _modes, callback) {
      keybinding = {
        name,
        settings,
        callback,
      }
      return 1
    },
    removeKeybinding(name) {
      if (keybinding?.name === name) {
        keybinding = null
      }
    },
  },
  notify: (_title, message) => notifications.push(message),
}
class Extension {
  path = GLib.path_get_dirname(ARGV[1])

  getSettings() {
    return {
      ...createSignals(),
      get_strv(key) {
        if (key === "desktop-shortcut") return [DESKTOP_ACCELERATOR]
        if (key === "blocked-applications") return ["code.desktop", "devin-desktop.desktop"]

        throw new Error(`Unknown GNOME setting: ${key}`)
      },
    }
  }
}

const shellGlobal = {
  display: {
    ...createSignals(),
    focus_window: {
      get_gtk_application_id: () => (browserWindow ? browserWindow.gtkId : "org.gnome.Ptyxis"),
      get_wm_class: () => browserWindow?.wmClass,
      get_pid: () => 0,
      desktopApp: { get_id: () => browserWindow?.desktopId },
      get_title: () => "Project terminal",
    },
  },
}

const ExtensionClass = createExtension(
  shellGlobal,
  Gio,
  extensionConsole,
  Meta,
  Shell,
  St,
  Main,
  Extension,
  OmpBridgeClient,
  createEnvelope,
  isPtyxisApplication,
  handoffFirefoxContext,
  isFirefoxApplication,
  SelectionCapture,
  sendDesktopSelection
)
const extension = new ExtensionClass()
extension.enable()

try {
  if (browserWindow) {
    await runDesktopShortcut(action)
  } else {
    await runPtyxisShortcut(action)
  }
} finally {
  extension.disable()
}

if (browserWindow) {
  print(JSON.stringify({ notifications, desktopCalls, clipboardReads }))
} else {
  print(JSON.stringify({ notifications, loggedErrors }))
}

function shortcutCallbackFor(accelerator) {
  if (!keybinding) return

  const { name, settings, callback } = keybinding
  if (settings.get_strv(name).includes(accelerator)) {
    return callback
  }
}

function pressRegisteredShortcut(accelerator) {
  const onShortcut = shortcutCallbackFor(accelerator)
  if (!onShortcut) {
    throw new Error(`No GNOME shortcut is registered for ${accelerator}`)
  }

  return onShortcut()
}

async function runPtyxisShortcut(action) {
  const capture = pressRegisteredShortcut(DESKTOP_ACCELERATOR)

  if (action === "stale-read-failure") {
    await Promise.resolve()
    extension.disable()
    extension.enable()
  } else if (action === "stale-send-failure") {
    await waitForTeardownSignal()
    extension.disable()
    extension.enable()
  } else {
    throw new Error(`Unknown extension test action: ${action}`)
  }

  await capture
}

async function runDesktopShortcut(action) {
  const services = []
  const overlappingPresses = []
  let alreadyPressedAgain = false

  function onCall(method, id, invocation) {
    desktopCalls.push({ method, id, destination: invocation.get_message().get_destination() })
    if (method === "Prepare") {
      if (action === "lose-focus") {
        changeFocus(null)
      } else if (action === "return-to-focus") {
        const sourceWindow = shellGlobal.display.focus_window
        changeFocus(null)
        changeFocus(sourceWindow)
      } else if (action === "lock-and-unlock") {
        changeLock(true)
        changeLock(false)
      } else if (action === "disable") {
        extension.disable()
        extension.enable()
      } else if (action === "replace-connection") {
        services[0].releaseName()
        services.push(startFirefoxService(101, onCall))
      } else if (action === "late-ambiguity") {
        services.push(startFirefoxService(102, onCall))
      }
    }

    if (method === "Commit") {
      if (action === "overlapping-press" && !alreadyPressedAgain) {
        alreadyPressedAgain = true
        overlappingPresses.push(pressRegisteredShortcut(DESKTOP_ACCELERATOR))
      } else if (action === "commit-declined") {
        invocation.return_dbus_error(
          "io.github.klondikemarlen.OmpSendContext.Firefox.Declined",
          "Not sent"
        )
        return
      } else if (action === "commit-error" || action === "lose-focus-during-commit") {
        if (action === "lose-focus-during-commit") {
          changeFocus(null)
        }
        invocation.return_dbus_error(
          "io.github.klondikemarlen.OmpSendContext.Firefox.Error",
          "Lost reply"
        )
        return
      } else if (action === "commit-timeout") {
        return
      }
    }

    const refused =
      (method === "Prepare" && action === "prepare-refused") ||
      (method === "Commit" && action === "commit-refused")
    invocation.return_value(new GLib.Variant("(b)", [!refused]))
  }

  if (action !== "unavailable") {
    services.push(startFirefoxService(101, onCall))
  }
  if (action === "ambiguous") {
    services.push(startFirefoxService(102, onCall))
  }
  if (action === "locked") {
    changeLock(true)
  }
  if (action === "no-focus") {
    changeFocus(null)
  }

  try {
    await shortcutCallbackFor(DESKTOP_ACCELERATOR)?.()
    await Promise.all(overlappingPresses)
  } finally {
    for (const service of services) {
      service.close()
    }
  }
}

function changeFocus(window) {
  shellGlobal.display.focus_window = window
  shellGlobal.display.emit("notify::focus-window")
}

function changeLock(isLocked) {
  Main.sessionMode.isLocked = isLocked
  Main.sessionMode.emit("updated")
}

function createSignals() {
  const callbacks = new Map()
  return {
    connectObject(signal, callback, owner) {
      callbacks.set(owner, { signal, callback })
    },
    disconnectObject(owner) {
      callbacks.delete(owner)
    },
    emit(signal) {
      for (const subscription of callbacks.values()) {
        if (subscription.signal === signal) subscription.callback()
      }
    },
  }
}

async function waitForTeardownSignal() {
  Gio._promisify(Gio.InputStream.prototype, "read_bytes_async", "read_bytes_finish")
  const standardInput = Gio.UnixInputStream.new(0, false)
  await standardInput.read_bytes_async(1, GLib.PRIORITY_DEFAULT, null)
}
