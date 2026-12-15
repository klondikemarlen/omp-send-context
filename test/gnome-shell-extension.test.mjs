import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

import { createEnvelope, isApplicationBlocked } from "#root/gnome-shell/context.js"

const [bridgeSource, extensionSource] = await Promise.all([
  readFile(new URL(import.meta.resolve("#root/gnome-shell/bridge.js")), "utf8"),
  readFile(new URL(import.meta.resolve("#root/gnome-shell/extension.js")), "utf8"),
])

// Node cannot load GNOME's GI and Shell modules, so supply their bindings to the real code.
const createExtensionClass = Function(
  "global",
  "Gio",
  "GLib",
  "Meta",
  "Shell",
  "Soup",
  "Main",
  "Extension",
  "createEnvelope",
  "isApplicationBlocked",
  "SelectionCapture",
  `${bridgeSource.replace(/^import .*$/gm, "").replace("export class", "class")}
${extensionSource.replace(/^import .*$/gm, "").replace("export default class", "class")}
return OmpSendContextExtension`
)

function createExtensionHarness(
  t,
  {
    application = "org.gnome.TextEditor.desktop",
    blocklist = [],
    captureSelection = () => Promise.resolve("selected document text"),
    bridgeStateRead,
  } = {}
) {
  const harness = {
    messages: [],
    notifications: [],
    selectionAccessed: false,
    bridgeStateAccessed: false,
  }
  const bridgeState = JSON.stringify({
    endpoint: "http://127.0.0.1:47687",
    token: "test-token",
  })

  const focusedWindow = {
    get_pid: () => 123,
    get_title: () => "Selected document",
  }
  let notifyFocusChanged
  const display = {
    focus_window: focusedWindow,
    connect: (_signal, callback) => {
      notifyFocusChanged = callback
      return 1
    },
    disconnect: () => {},
  }
  harness.focusAwayAndBack = () => {
    display.focus_window = null
    notifyFocusChanged()
    display.focus_window = focusedWindow
    notifyFocusChanged()
  }

  const Gio = {
    _promisify: () => {},
    File: {
      new_for_path: () => ({
        load_contents_async: async () => {
          harness.bridgeStateAccessed = true
          if (bridgeStateRead) {
            bridgeStateRead.started.resolve()
            await bridgeStateRead.resume.promise
          }

          return [new TextEncoder().encode(bridgeState), null]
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
          get_port: () => Number(endpoint.port),
        }
      },
    },
    build_filenamev: (parts) => parts.join("/"),
    get_home_dir: () => "/home/test",
  }
  const Meta = { KeyBindingFlags: { NONE: 0 } }
  const Shell = {
    ActionMode: { NORMAL: 0 },
    WindowTracker: {
      get_default: () => ({
        get_window_app: () => ({
          get_id: () => application,
        }),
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
          harness.messages.push({ uri, body })
        },
      }),
    },
    Session: class {
      async send_and_read_async() {}
      abort() {}
    },
  }
  const Main = {
    wm: {
      addKeybinding: (_name, _settings, _flags, _modes, callback) => {
        harness.shortcut = callback
      },
      removeKeybinding: () => {},
    },
    notify: (_title, message) => harness.notifications.push(message),
  }
  class Extension {
    getSettings() {
      return {
        get_strv: () => blocklist,
      }
    }
  }

  class SelectionCapture {
    capture() {
      harness.selectionAccessed = true
      return captureSelection()
    }

    close() {}
  }

  const ExtensionClass = createExtensionClass(
    { display },
    Gio,
    GLib,
    Meta,
    Shell,
    Soup,
    Main,
    Extension,
    createEnvelope,
    isApplicationBlocked,
    SelectionCapture
  )
  harness.extension = new ExtensionClass()
  t.after(() => harness.extension.disable())
  return harness
}

test("when a permitted application sends selected text, the generic handoff is delivered once", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t)
  harness.extension.enable()

  // Act
  await harness.shortcut()

  // Assert
  assert.equal(harness.messages.length, 1)
  assert.equal(harness.messages[0].uri, "http://127.0.0.1:47687/context")
  const envelope = JSON.parse(new TextDecoder().decode(harness.messages[0].body))
  assert.equal(envelope.source, "gnome")
  assert.equal(envelope.metadata.application, "org.gnome.TextEditor.desktop")
  assert.match(envelope.prompt, /selected document text/)
})

test("when an application is blocked, neither selection nor OMP state is accessed", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t, {
    application: "firefox_firefox.desktop",
    blocklist: ["firefox_firefox.desktop"],
  })
  harness.extension.enable()

  // Act
  await harness.shortcut()

  // Assert
  assert.equal(harness.selectionAccessed, false)
  assert.equal(harness.bridgeStateAccessed, false)
  assert.deepEqual(harness.messages, [])
})

test("when a window has no canonical desktop ID, neither selection nor OMP state is accessed", async (t) => {
  // Arrange
  const harness = createExtensionHarness(t, {
    application: "window:123",
  })
  harness.extension.enable()

  // Act
  await harness.shortcut()

  // Assert
  assert.equal(harness.selectionAccessed, false)
  assert.equal(harness.bridgeStateAccessed, false)
})

test("when focus changes away and back during selection capture, stale text is not sent", async (t) => {
  // Arrange
  const selection = Promise.withResolvers()
  const harness = createExtensionHarness(t, {
    captureSelection: () => selection.promise,
  })
  harness.extension.enable()
  const handoff = harness.shortcut()
  assert.equal(harness.selectionAccessed, true)

  // Act
  harness.focusAwayAndBack()
  selection.resolve("stale selection")
  await handoff

  // Assert
  assert.deepEqual(harness.messages, [])
  assert.equal(harness.bridgeStateAccessed, false)
})

test("when focus changes away and back while OMP state is loading, captured text is not delivered", async (t) => {
  // Arrange
  const bridgeStateRead = {
    started: Promise.withResolvers(),
    resume: Promise.withResolvers(),
  }
  const harness = createExtensionHarness(t, {
    bridgeStateRead,
  })
  harness.extension.enable()
  const handoff = harness.shortcut()
  await Promise.race([bridgeStateRead.started.promise, handoff])
  assert.equal(harness.bridgeStateAccessed, true)

  // Act
  harness.focusAwayAndBack()
  bridgeStateRead.resume.resolve()
  await handoff

  // Assert
  assert.deepEqual(harness.messages, [])
})

test("when the shortcut is repeated during capture, only one handoff is delivered", async (t) => {
  // Arrange
  const selection = Promise.withResolvers()
  const harness = createExtensionHarness(t, {
    captureSelection: () => selection.promise,
  })
  harness.extension.enable()
  const firstHandoff = harness.shortcut()
  assert.equal(harness.selectionAccessed, true)

  // Act
  await harness.shortcut()
  selection.resolve("one selection")
  await firstHandoff

  // Assert
  assert.equal(harness.messages.length, 1)
  const envelope = JSON.parse(new TextDecoder().decode(harness.messages[0].body))
  assert.match(envelope.prompt, /one selection/)
})

test("when selection arrives after re-enable, the old capture does not deliver or notify", async (t) => {
  // Arrange
  const selection = Promise.withResolvers()
  const harness = createExtensionHarness(t, {
    captureSelection: () => selection.promise,
  })
  harness.extension.enable()
  const handoff = harness.shortcut()
  assert.equal(harness.selectionAccessed, true)

  // Act
  harness.extension.disable()
  harness.extension.enable()
  selection.resolve("late selection")
  await handoff

  // Assert
  assert.deepEqual(harness.messages, [])
  assert.deepEqual(harness.notifications, [])
})

test("when OMP state arrives after re-enable, the old capture cannot send or notify", async (t) => {
  // Arrange
  const bridgeStateRead = {
    started: Promise.withResolvers(),
    resume: Promise.withResolvers(),
  }
  const harness = createExtensionHarness(t, {
    bridgeStateRead,
  })
  harness.extension.enable()
  const handoff = harness.shortcut()
  await Promise.race([bridgeStateRead.started.promise, handoff])
  assert.equal(harness.bridgeStateAccessed, true)

  // Act
  harness.extension.disable()
  harness.extension.enable()
  bridgeStateRead.resume.resolve()
  await handoff

  // Assert
  assert.deepEqual(harness.messages, [])
  assert.deepEqual(harness.notifications, [])
})
