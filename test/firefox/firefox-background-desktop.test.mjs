import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import vm from "node:vm"

async function readExtensionFile(file) {
  return readFile(new URL(`../../firefox/${file}`, import.meta.url), "utf8")
}

const manifest = JSON.parse(await readExtensionFile("manifest.json"))
const [backgroundScripts, contentScripts] = await Promise.all([
  Promise.all(manifest.background.scripts.map(readExtensionFile)),
  Promise.all(manifest.content_scripts[0].js.map(readExtensionFile)),
])
const pageUrl = "https://github.com/org/repo/pull/42/files"
const lineAnchor = "diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R8"
const requestId = "a8146b47-ce14-492d-9b4d-1702c3ff6da3"
const settled = () => new Promise((resolve) => setImmediate(resolve))

function event() {
  const listeners = []
  return {
    addListener(listener) {
      listeners.push(listener)
    },
    async emit(...args) {
      return Promise.all(listeners.map((listener) => listener(...args)))
    },
  }
}

function createFirefox({
  os = "linux",
  preferences = new Map(),
  hostAvailable = true,
  nativeDelivery = { ok: true },
} = {}) {
  let now = 0
  const timers = new Map()
  const ports = []
  const nativeDeliveries = []
  const controlReplies = []
  const clipboardWrites = []
  let selectedText = "Original selection"
  let pageEvents
  let contentMessages
  let focusedWindow = { id: 12, focused: true }
  let activeTab = { id: 42, url: pageUrl, status: "complete" }
  let resolveDocumentConfirmation
  let delayDocumentConfirmation = false
  const popupUrl = "moz-extension://test/popup.html"
  const browser = {
    runtime: {
      onMessage: event(),
      getURL: () => popupUrl,
      getPlatformInfo: async () => ({ os }),
      sendMessage: async () => {},
      async sendNativeMessage(host, envelope) {
        nativeDeliveries.push({ host, envelope })
        return nativeDelivery
      },
      connectNative(host) {
        const port = {
          host,
          closed: false,
          onMessage: event(),
          onDisconnect: event(),
          postMessage(reply) {
            if (port.closed) throw new Error("Native port closed")

            controlReplies.push({ ...reply })
          },
          disconnect() {
            if (port.closed) return

            port.closed = true
            port.onDisconnect.emit()
          },
        }
        ports.push(port)
        if (!hostAvailable) setImmediate(() => port.disconnect())
        return port
      },
    },
    windows: {
      onFocusChanged: event(),
      getLastFocused: async () => focusedWindow,
    },
    tabs: {
      onActivated: event(),
      onUpdated: event(),
      onDetached: event(),
      onRemoved: event(),
      async query({ windowId }) {
        return windowId === focusedWindow.id ? [activeTab] : []
      },
      async sendMessage(tabId, message, options) {
        if (tabId !== activeTab.id || (message.type !== "notify" && options?.frameId !== 0)) {
          throw new Error("No top-frame receiver")
        }

        const [response] = await contentMessages.emit(message)
        if (delayDocumentConfirmation && message.type === "confirm-desktop-document") {
          return new Promise((resolve) => {
            resolveDocumentConfirmation = () => resolve(response)
          })
        }
        return response
      },
    },
    browserAction: {
      async setIcon() {},
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
      async setTitle() {},
    },
    menus: { create() {}, onClicked: event() },
    commands: { onCommand: event() },
  }

  function loadDocument() {
    contentMessages = event()
    pageEvents = new EventTarget()
    const location = { href: pageUrl }
    const content = vm.createContext({
      URL,
      browser: { runtime: { onMessage: contentMessages, sendMessage: async () => {} } },
      window: {
        location,
        addEventListener: pageEvents.addEventListener.bind(pageEvents),
        getSelection: () => ({
          toString: () => selectedText,
          rangeCount: 1,
          getRangeAt: () => ({ intersectsNode: () => true }),
        }),
      },
      document: {
        title: "Test pull request",
        location,
        hasFocus: () => focusedWindow.focused,
        createElement: () => ({ style: {} }),
        body: { append() {} },
        querySelectorAll: (selector) => {
          if (!selector.includes(".blob-code")) return []

          return [
            {
              classList: { contains: (name) => name === "blob-code-addition" },
              closest: (query) => {
                if (query === "[data-tagsearch-path]") {
                  return { getAttribute: () => "src/example.ts" }
                }

                return {
                  querySelector: (cell) =>
                    cell.includes("addition")
                      ? { getAttribute: (name) => (name === "data-line-number" ? "8" : lineAnchor) }
                      : undefined,
                }
              },
            },
          ]
        },
      },
      setTimeout() {},
    })
    for (const source of contentScripts) vm.runInContext(source, content)
  }

  loadDocument()
  const background = vm.createContext({
    URL,
    browser,
    navigator: {
      clipboard: {
        async writeText(text) {
          clipboardWrites.push(text)
        },
      },
    },
    localStorage: {
      getItem: (key) => preferences.get(key) ?? null,
      setItem: (key, value) => preferences.set(key, value),
      removeItem: (key) => preferences.delete(key),
    },
    performance: { now: () => now },
    setTimeout(callback, ms) {
      const handle = Symbol()
      timers.set(handle, { callback, expires: now + ms })
      return handle
    },
    clearTimeout(handle) {
      timers.delete(handle)
    },
  })
  for (const source of backgroundScripts) vm.runInContext(source, background)

  return {
    ports,
    nativeDeliveries,
    controlReplies,
    clipboardWrites,
    browser,
    loadDocument,
    pageEvent: (type) => pageEvents.dispatchEvent(new Event(type)),
    selectText: (text) => (selectedText = text),
    setWindow: (window) => (focusedWindow = window),
    setTab: (tab) => (activeTab = { ...activeTab, ...tab }),
    advance(ms) {
      now += ms
      for (const [handle, timer] of timers) {
        if (timer.expires <= now) {
          timers.delete(handle)
          timer.callback()
        }
      }
    },
    delayConfirmation: () => (delayDocumentConfirmation = true),
    finishConfirmation: () => resolveDocumentConfirmation(),
    installHost: () => (hostAvailable = true),
    async fromPopup(message) {
      const responses = await browser.runtime.onMessage.emit(message, { url: popupUrl })
      return { ...responses.find((response) => response !== undefined) }
    },
    async request(type, id = requestId) {
      await ports.at(-1).onMessage.emit({ type, id })
      await settled()
      return controlReplies.at(-1)
    },
  }
}

async function enableHandoff(firefox) {
  return firefox.fromPopup({ type: "set-desktop-handoff", enabled: true })
}

test("when Firefox starts without opt-in, desktop handoff is off", async () => {
  // Arrange
  const firefox = createFirefox({ hostAvailable: false })

  // Act
  const initialState = await firefox.fromPopup({ type: "get-desktop-handoff" })

  // Assert
  assert.deepEqual(initialState, {
    supported: true,
    enabled: false,
    connected: false,
  })
  assert.equal(firefox.ports.length, 0)
})

test("when a web page requests opt-in, Firefox does not start the desktop host", async () => {
  // Arrange
  const firefox = createFirefox()

  // Act
  await firefox.browser.runtime.onMessage.emit(
    { type: "set-desktop-handoff", enabled: true },
    { url: pageUrl }
  )
  await settled()

  // Assert
  assert.equal(firefox.ports.length, 0)
})

test("when the host is missing at opt-in, Firefox stays enabled but disconnected", async () => {
  // Arrange
  const firefox = createFirefox({ hostAvailable: false })

  // Act
  await enableHandoff(firefox)
  await settled()
  const state = await firefox.fromPopup({ type: "get-desktop-handoff" })

  // Assert
  assert.deepEqual(state, {
    supported: true,
    enabled: true,
    connected: false,
  })
  assert.equal(firefox.ports.length, 1)
})

test("when the missing host is installed, Reconnect opens a new desktop port", async () => {
  // Arrange
  const firefox = createFirefox({ hostAvailable: false })
  await enableHandoff(firefox)
  await settled()
  firefox.installHost()

  // Act
  const reconnected = await firefox.fromPopup({ type: "reconnect-desktop-handoff" })

  // Assert
  assert.equal(reconnected.connected, true)
  assert.equal(firefox.ports.at(-1).host, "omp_send_context_desktop")
  assert.equal(firefox.ports.length, 2)
})

test("when Firefox restarts after opt-in, the desktop host reconnects", async () => {
  // Arrange
  const preferences = new Map()
  await enableHandoff(createFirefox({ preferences }))

  // Act
  const restarted = createFirefox({ preferences })
  await settled()

  // Assert
  assert.equal(restarted.ports.length, 1)
})

test("when handoff is disabled after restart, Firefox closes the port and stays disconnected", async () => {
  // Arrange
  const preferences = new Map()
  await enableHandoff(createFirefox({ preferences }))
  const restarted = createFirefox({ preferences })
  await settled()

  // Act
  await restarted.fromPopup({ type: "set-desktop-handoff", enabled: false })
  const afterDisable = createFirefox({ preferences })
  await settled()

  // Assert
  assert.equal(restarted.ports[0].closed, true)
  assert.equal(afterDisable.ports.length, 0)
})

test("when Firefox runs on macOS, opt-in does not start the desktop host", async () => {
  // Arrange
  const firefox = createFirefox({ os: "mac" })

  // Act
  const result = await enableHandoff(firefox)

  // Assert
  assert.deepEqual(result, { supported: false })
  assert.equal(firefox.ports.length, 0)
})

test("when Firefox prepares a desktop selection, it waits for commit before delivery", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)

  // Act
  await firefox.request("prepare")

  // Assert
  assert.deepEqual(firefox.controlReplies, [{ type: "prepared", id: requestId, ok: true }])
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.deepEqual(firefox.clipboardWrites, [])
})

test("when a desktop request is replayed, Firefox delivers the original selection once", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  await firefox.request("prepare")
  firefox.selectText("Later selection")

  // Act
  await firefox.request("commit")
  await firefox.request("commit")
  await firefox.request("prepare")
  await firefox.request("commit")

  // Assert
  assert.deepEqual(firefox.controlReplies.slice(1), [
    { type: "committed", id: requestId, ok: true },
    { type: "committed", id: requestId, ok: false },
    { type: "prepared", id: requestId, ok: false },
    { type: "committed", id: requestId, ok: false },
  ])
  assert.equal(firefox.nativeDeliveries.length, 1)
  const [{ host, envelope }] = firefox.nativeDeliveries
  assert.equal(host, "omp_send_context")
  assert.equal(envelope.metadata.url, `${pageUrl}#${lineAnchor}`)
  assert.match(envelope.prompt, /Original selection/)
  assert.doesNotMatch(envelope.prompt, /Later selection/)
})

test("when native delivery fails at commit, Firefox copies the prompt once", async () => {
  // Arrange
  const firefox = createFirefox({ nativeDelivery: { ok: false } })
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")
  const copiesBeforeCommit = firefox.clipboardWrites.length

  // Act
  const committed = await firefox.request("commit")
  const repeated = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(copiesBeforeCommit, 0)
  assert.equal(committed.ok, true)
  assert.equal(repeated.ok, false)
  assert.equal(firefox.nativeDeliveries.length, 1)
  assert.deepEqual(firefox.clipboardWrites, [firefox.nativeDeliveries[0].envelope.prompt])
})

test("when the selection is empty, Firefox refuses preparation and delivery", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  firefox.selectText("")

  // Act
  const prepared = await firefox.request("prepare")
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, false)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.deepEqual(firefox.clipboardWrites, [])
})

test("when the document is replaced at the same URL, Firefox rejects the commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.loadDocument()
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when Firefox loses and regains focus, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  await firefox.browser.windows.onFocusChanged.emit(-1)
  await firefox.browser.windows.onFocusChanged.emit(12)
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the user switches tabs and returns, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  await firefox.browser.tabs.onActivated.emit({ windowId: 12, tabId: 43 })
  await firefox.browser.tabs.onActivated.emit({ windowId: 12, tabId: 42 })
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the page loses focus to browser chrome, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.pageEvent("blur")
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the page leaves for another document, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.pageEvent("pagehide")
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the active tab starts navigating, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  await firefox.browser.tabs.onUpdated.emit(42, { status: "loading" }, { active: true })
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the window is unfocused at commit time, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.setWindow({ id: 12, focused: false })
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the active tab differs at commit time, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.setTab({ id: 43 })
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the prepared request expires, Firefox rejects the desktop commit", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")

  // Act
  firefox.advance(4001)
  const committed = await firefox.request("commit")

  // Assert
  assert.equal(prepared.ok, true)
  assert.equal(committed.ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

test("when the native port disconnects during document recheck, Firefox starts no delivery", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")
  firefox.delayConfirmation()
  const pendingCommit = firefox.request("commit")
  await settled()

  // Act
  firefox.ports.at(-1).disconnect()
  firefox.finishConfirmation()
  await pendingCommit

  // Assert
  assert.equal(prepared.ok, true)
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.ok(!firefox.controlReplies.some((reply) => reply.type === "committed" && reply.ok))
})

test("when the response budget expires during document recheck, Firefox starts no delivery", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")
  firefox.delayConfirmation()
  const pendingCommit = firefox.request("commit")
  await settled()

  // Act
  firefox.advance(1501)
  firefox.finishConfirmation()
  await pendingCommit

  // Assert
  assert.equal(prepared.ok, true)
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.ok(!firefox.controlReplies.some((reply) => reply.type === "committed" && reply.ok))
})

test("when the acknowledgement cannot be written during document recheck, Firefox starts no delivery", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  const prepared = await firefox.request("prepare")
  firefox.delayConfirmation()
  const pendingCommit = firefox.request("commit")
  await settled()

  // Act
  firefox.ports.at(-1).closed = true
  firefox.finishConfirmation()
  await pendingCommit

  // Assert
  assert.equal(prepared.ok, true)
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.ok(!firefox.controlReplies.some((reply) => reply.type === "committed" && reply.ok))
})
