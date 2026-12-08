import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

import { createEnvelope, isPtyxisApplication } from "#root/gnome-shell/context.js"

const [bridgeSource, extensionSource] = await Promise.all([
  readFile(new URL(import.meta.resolve("#root/gnome-shell/bridge.js")), "utf8"),
  readFile(new URL(import.meta.resolve("#root/gnome-shell/extension.js")), "utf8"),
])

const loadExtension = Function(
  "Gio",
  "GLib",
  "Meta",
  "Shell",
  "Soup",
  "St",
  "Main",
  "Extension",
  "createEnvelope",
  "isPtyxisApplication",
  "handoffFirefoxContext",
  "isFirefoxApplication",
  "SelectionCapture",
  "sendDesktopSelection",
  `${`${bridgeSource}\n${extensionSource}`
    .replace(/^import .*$/gm, "")
    .replace("export class", "class")
    .replace("export default class", "class")}\nreturn OmpSendContextExtension`
)

const ptyxisWindow = {
  get_gtk_application_id: () => "org.gnome.Ptyxis",
  get_title: () => "Project terminal",
  get_wm_class: () => null,
}
const firefoxWindow = {
  get_gtk_application_id: () => null,
  get_wm_class: () => "firefox",
}
const editorWindow = {
  get_gtk_application_id: () => "com.visualstudio.code",
  get_wm_class: () => "Code",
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

function createExtensionHarness(t) {
  // Arrange
  const notifications = []
  const messages = []
  let binding = null
  let accelerators = ["<Ctrl><Shift>j"]
  let blockedApplications = ["code.desktop"]
  const settings = {
    ...createSignals(),
    get_strv(key) {
      if (key === "blocked-applications") return blockedApplications

      return accelerators
    },
  }
  let clipboardCallback
  let replyToClipboard = true
  let waitForBridgeStateRead = false
  let completeBridgeStateRead
  const state = JSON.stringify({ endpoint: "http://127.0.0.1:47687", token: "test-token" })
  const previousDisplay = Object.getOwnPropertyDescriptor(global, "display")

  const display = {
    ...createSignals(),
    focus_window: ptyxisWindow,
  }
  global.display = display

  const Gio = {
    _promisify: () => {},
    Cancellable: class {
      cancel() {}
    },
    File: {
      new_for_path: () => ({
        load_contents_async: () => {
          if (!waitForBridgeStateRead) {
            return Promise.resolve([new TextEncoder().encode(state), null])
          }

          return new Promise((resolve) => {
            completeBridgeStateRead = () => resolve([new TextEncoder().encode(state), null])
          })
        },
      }),
    },
  }
  const GLib = {
    Bytes: { new: (value) => value },
    PRIORITY_DEFAULT: 0,
    UriFlags: { NONE: 0 },
    Uri: {
      parse: (value) => {
        const endpoint = new URL(value)
        return {
          get_scheme: () => endpoint.protocol.slice(0, -1),
          get_host: () => endpoint.hostname,
          get_port: () => (endpoint.port ? Number(endpoint.port) : -1),
        }
      },
    },
    build_filenamev: (parts) => parts.join("/"),
    get_home_dir: () => "/home/test",
  }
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
  const Soup = {
    Message: {
      new: (_method, uri) => ({
        uri,
        status_code: 200,
        request_headers: { append: () => {} },
        set_request_body_from_bytes: (_contentType, body) => {
          messages.push({ uri, body })
        },
      }),
    },
    Session: class {
      async send_and_read_async() {}
      abort() {}
    },
  }
  const St = {
    ClipboardType: { PRIMARY: "primary" },
    Clipboard: {
      get_default: () => ({
        get_text: (_type, callback) => {
          clipboardCallback = callback
          if (replyToClipboard) {
            callback(null, "selected terminal text")
          }
        },
      }),
    },
  }
  const Main = {
    sessionMode: {
      ...createSignals(),
      isLocked: false,
      isGreeter: false,
    },
    wm: {
      addKeybinding: (name, settings, _flags, _modes, callback) => {
        assert.equal(binding, null, "GNOME must not register a duplicate binding")
        binding = { name, settings, callback }
        return 1
      },
      removeKeybinding: (name) => {
        assert.equal(binding?.name, name, "Mutter warns when removing an unregistered binding")
        binding = null
      },
    },
    notify: (_title, message) => notifications.push(message),
  }
  class Extension {
    getSettings() {
      return settings
    }
  }

  const ExtensionClass = loadExtension(
    Gio,
    GLib,
    Meta,
    Shell,
    Soup,
    St,
    Main,
    Extension,
    createEnvelope,
    isPtyxisApplication,
    () => assert.fail("Ptyxis must not dispatch to Firefox"),
    (applicationId) => applicationId === "firefox",
    class {
      close() {}
    },
    () => assert.fail("Excluded applications must never reach accessibility capture")
  )
  const extension = new ExtensionClass()
  let isEnabled = false

  function disable() {
    assert.ok(isEnabled, "Shell only disables an enabled extension")
    extension.disable()
    isEnabled = false
  }

  t.after(() => {
    if (isEnabled) disable()

    if (previousDisplay) {
      Object.defineProperty(global, "display", previousDisplay)
    } else {
      delete global.display
    }
  })

  return {
    enable() {
      assert.ok(!isEnabled, "Shell only enables a disabled extension")
      extension.enable()
      isEnabled = true
    },
    disable,
    display,
    messages,
    notifications,
    get shortcut() {
      return binding?.callback
    },
    setFocus(window) {
      display.focus_window = window
      display.emit("notify::focus-window")
    },
    setLocked(isLocked) {
      Main.sessionMode.isLocked = isLocked
      Main.sessionMode.emit("updated")
    },
    setAccelerators(value) {
      accelerators = value
    },
    setBlockedApplications(ids) {
      blockedApplications = ids
      settings.emit("changed::blocked-applications")
    },
    async pressShortcut(accelerator) {
      if (binding?.settings.get_strv(binding.name).includes(accelerator)) {
        await binding.callback()
      }
    },
    get clipboardCallback() {
      return clipboardCallback
    },
    set replyToClipboard(value) {
      replyToClipboard = value
    },
    set waitForBridgeStateRead(value) {
      waitForBridgeStateRead = value
    },
    get completeBridgeStateRead() {
      return completeBridgeStateRead
    },
  }
}

test("when enabled and a Ptyxis selection is sent, the bridge receives it", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()

  // Act
  harness.shortcut()
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.equal(harness.messages.length, 1)
  assert.equal(harness.messages[0].uri, "http://127.0.0.1:47687/context")
  assert.equal(harness.notifications.length, 1)
})

test("when only the window tracker identifies Ptyxis, the shortcut delivers the terminal selection", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.setFocus({
    get_gtk_application_id: () => null,
    get_wm_class: () => null,
    get_title: () => "Tracked terminal",
    desktopApp: { get_id: () => "org.gnome.Ptyxis.desktop" },
  })
  harness.enable()

  // Act
  await harness.shortcut()

  // Assert
  assert.equal(harness.messages.length, 1)
  const envelope = JSON.parse(new TextDecoder().decode(harness.messages[0].body))
  assert.equal(envelope.metadata.application, "org.gnome.Ptyxis.desktop")
  assert.match(envelope.prompt, /selected terminal text/)
})

test("when clipboard selection arrives after disable and re-enable, stale work is ignored", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()
  harness.replyToClipboard = false
  harness.shortcut()
  const staleClipboardCallback = harness.clipboardCallback

  // Act
  harness.disable()
  harness.enable()
  staleClipboardCallback(null, "late selection")
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.equal(harness.messages.length, 0)
  assert.deepEqual(harness.notifications, [])
})

test("when bridge state arrives after disable and re-enable, stale work is ignored", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()
  harness.waitForBridgeStateRead = true
  harness.shortcut()
  await new Promise((resolve) => setImmediate(resolve))

  // Act
  harness.disable()
  harness.enable()
  harness.completeBridgeStateRead()
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.equal(harness.messages.length, 0)
  assert.deepEqual(harness.notifications, [])
})

test("when focus crosses editor and supported windows, only supported windows hold the shortcut", (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.setFocus(editorWindow)

  // Act
  harness.enable()
  const inEditorOnEnable = harness.shortcut
  harness.setFocus(firefoxWindow)
  const inFirefox = harness.shortcut
  harness.setFocus(ptyxisWindow)
  const inPtyxis = harness.shortcut
  harness.setFocus(editorWindow)

  // Assert
  assert.equal(inEditorOnEnable, undefined)
  assert.equal(typeof inFirefox, "function")
  assert.equal(inPtyxis, inFirefox)
  assert.equal(harness.shortcut, undefined)
})

test("when locking and unlocking over a supported window, the binding is removed and restored", (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.setLocked(true)

  // Act
  harness.enable()
  const onLockedEnable = harness.shortcut
  harness.setLocked(false)
  const afterUnlock = harness.shortcut
  harness.setLocked(true)
  const afterLock = harness.shortcut
  harness.setLocked(false)

  // Assert
  assert.equal(onLockedEnable, undefined)
  assert.equal(typeof afterUnlock, "function")
  assert.equal(afterLock, undefined)
  assert.equal(typeof harness.shortcut, "function")
})

test("when focus becomes null, disabling leaves no listener that can grab the shortcut again", (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()

  // Act
  harness.setFocus(null)
  const withoutFocus = harness.shortcut
  harness.disable()
  harness.setFocus(ptyxisWindow)
  harness.setLocked(false)

  // Assert
  assert.equal(withoutFocus, undefined)
  assert.equal(harness.shortcut, undefined)
})

test("when the extension is disabled while Ptyxis holds the shortcut, it releases the key grab", (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.setFocus(ptyxisWindow)
  harness.enable()
  const shortcutBeforeDisable = harness.shortcut

  // Act
  harness.disable()

  // Assert
  assert.equal(typeof shortcutBeforeDisable, "function")
  assert.equal(harness.shortcut, undefined)
})

test("when settings change or clear, only the latest configured shortcut sends", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()

  // Act
  harness.setAccelerators(["<Ctrl><Alt>u"])
  await harness.pressShortcut("<Ctrl><Shift>j")
  const sendsWithOldAccelerator = harness.messages.length
  await harness.pressShortcut("<Ctrl><Alt>u")
  const sendsWithEditedAccelerator = harness.messages.length
  harness.setAccelerators([])
  await harness.pressShortcut("<Ctrl><Alt>u")
  const sendsWhileCleared = harness.messages.length
  harness.setAccelerators(["<Super>k"])
  await harness.pressShortcut("<Super>k")
  const sendsWhileFocused = harness.messages.length
  harness.setFocus(editorWindow)
  harness.setAccelerators(["<Ctrl><Alt>u"])
  await harness.pressShortcut("<Ctrl><Alt>u")
  const sendsInEditor = harness.messages.length
  harness.setFocus(ptyxisWindow)
  await harness.pressShortcut("<Super>k")
  const sendsWithOldAcceleratorAfterRefocus = harness.messages.length
  await harness.pressShortcut("<Ctrl><Alt>u")

  // Assert
  assert.equal(sendsWithOldAccelerator, 0)
  assert.equal(sendsWithEditedAccelerator, 1)
  assert.equal(sendsWhileCleared, 1)
  assert.equal(sendsWhileFocused, 2)
  assert.equal(sendsInEditor, 2)
  assert.equal(sendsWithOldAcceleratorAfterRefocus, 2)
  assert.equal(harness.messages.length, 3)
})

test("when the shell has changed focus before notifying the extension, the old binding cannot send", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()

  // Act
  harness.display.focus_window = editorWindow
  await harness.shortcut()

  // Assert
  assert.equal(harness.clipboardCallback, undefined)
  assert.deepEqual(harness.messages, [])
})

test("when a removed callback arrives after focus returns, only the current binding can send", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.enable()
  const removedShortcut = harness.shortcut
  harness.setFocus(editorWindow)
  harness.setFocus(ptyxisWindow)

  // Act
  await removedShortcut()
  const sendsAfterRemovedShortcut = harness.messages.length
  await harness.shortcut()

  // Assert
  assert.equal(sendsAfterRemovedShortcut, 0)
  assert.equal(harness.messages.length, 1)
})

test("when the blocklist changes during a Ptyxis capture, the pending selection still sends", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.extension.enable()
  harness.replyToClipboard = false
  const pending = harness.shortcut()

  // Act
  harness.setBlockedApplications(["org.gnome.TextEditor.desktop"])
  harness.clipboardCallback(null, "pending terminal selection")
  await pending

  // Assert
  assert.equal(harness.messages.length, 1)
  const envelope = JSON.parse(new TextDecoder().decode(harness.messages[0].body))
  assert.match(envelope.prompt, /pending terminal selection/)
})

test("when the focused desktop application is blocked, its shortcut is released immediately", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.setFocus({
    get_gtk_application_id: () => "org.gnome.TextEditor",
    get_wm_class: () => "gnome-text-editor",
    desktopApp: {
      get_id: () => "org.gnome.TextEditor.desktop",
    },
  })
  harness.extension.enable()
  const previousShortcut = harness.shortcut

  // Act
  harness.setBlockedApplications(["org.gnome.TextEditor.desktop"])
  await previousShortcut()

  // Assert
  assert.equal(harness.shortcut, undefined)
  assert.deepEqual(harness.messages, [])
  assert.deepEqual(harness.notifications, [])
})
