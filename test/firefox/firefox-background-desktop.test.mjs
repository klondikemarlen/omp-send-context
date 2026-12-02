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
      onInstalled: event(),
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
    menus: { onClicked: event() },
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

test("an unavailable desktop host is tried only after opt-in and reconnects on request after install", async () => {
  // Arrange
  const preferences = new Map()
  const firefox = createFirefox({ preferences, hostAvailable: false })

  // Act
  const initialState = await firefox.fromPopup({ type: "get-desktop-handoff" })

  // Assert
  assert.deepEqual(initialState, {
    supported: true,
    enabled: false,
    connected: false,
  })
  await firefox.browser.runtime.onMessage.emit(
    { type: "set-desktop-handoff", enabled: true },
    { url: pageUrl }
  )
  assert.equal(firefox.ports.length, 0)

  await enableHandoff(firefox)
  await settled()
  assert.deepEqual(await firefox.fromPopup({ type: "get-desktop-handoff" }), {
    supported: true,
    enabled: true,
    connected: false,
  })
  assert.equal(firefox.ports.length, 1)

  firefox.installHost()
  const reconnected = await firefox.fromPopup({ type: "reconnect-desktop-handoff" })
  assert.equal(reconnected.connected, true)
  assert.equal(firefox.ports.at(-1).host, "omp_send_context_desktop")
  assert.equal(firefox.ports.length, 2)

  const restarted = createFirefox({ preferences })
  await settled()
  assert.equal(restarted.ports.length, 1)
  await restarted.fromPopup({ type: "set-desktop-handoff", enabled: false })
  assert.equal(restarted.ports[0].closed, true)
  const afterDisable = createFirefox({ preferences })
  await settled()
  assert.equal(afterDisable.ports.length, 0)
})

test("a non-Linux Firefox background never starts the desktop host", async () => {
  // Arrange
  const firefox = createFirefox({ os: "mac" })

  // Act
  const result = await enableHandoff(firefox)

  // Assert
  assert.deepEqual(result, { supported: false })
  assert.equal(firefox.ports.length, 0)
})

test("desktop prepare captures rich data without sending it; commit delivers the original selection exactly once", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)

  // Act
  await firefox.request("prepare")

  // Assert
  assert.deepEqual(firefox.controlReplies, [{ type: "prepared", id: requestId, ok: true }])
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.deepEqual(firefox.clipboardWrites, [])

  // Act
  firefox.selectText("Later selection")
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

test("an accepted commit uses the existing clipboard fallback once if normal delivery fails", async () => {
  // Arrange
  const firefox = createFirefox({ nativeDelivery: { ok: false } })
  await enableHandoff(firefox)

  // Act
  assert.equal((await firefox.request("prepare")).ok, true)
  assert.deepEqual(firefox.clipboardWrites, [])
  assert.equal((await firefox.request("commit")).ok, true)
  assert.equal((await firefox.request("commit")).ok, false)

  // Assert
  assert.equal(firefox.nativeDeliveries.length, 1)
  assert.deepEqual(firefox.clipboardWrites, [firefox.nativeDeliveries[0].envelope.prompt])
})

test("an empty selection cleanly rejects prepare without starting either delivery path", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  firefox.selectText("")

  // Act
  assert.equal((await firefox.request("prepare")).ok, false)
  assert.equal((await firefox.request("commit")).ok, false)

  // Assert
  assert.deepEqual(firefox.nativeDeliveries, [])
  assert.deepEqual(firefox.clipboardWrites, [])
})

test("a focused document replacement at the same URL does not acknowledge the original capture", async () => {
  // Arrange
  const firefox = createFirefox()
  await enableHandoff(firefox)
  await firefox.request("prepare")

  // Act
  firefox.loadDocument()

  // Assert
  assert.equal((await firefox.request("commit")).ok, false)
  assert.deepEqual(firefox.nativeDeliveries, [])
})

const changedOrigins = {
  "the app loses and regains focus": async (firefox) => {
    await firefox.browser.windows.onFocusChanged.emit(-1)
    await firefox.browser.windows.onFocusChanged.emit(12)
  },
  "another tab is activated and the original tab reselected": async (firefox) => {
    await firefox.browser.tabs.onActivated.emit({ windowId: 12, tabId: 43 })
    await firefox.browser.tabs.onActivated.emit({ windowId: 12, tabId: 42 })
  },
  "focus leaves the page for browser chrome and returns": (firefox) => firefox.pageEvent("blur"),
  "the page leaves for another document and returns from history": (firefox) =>
    firefox.pageEvent("pagehide"),
  "an active tab navigation starts": (firefox) =>
    firefox.browser.tabs.onUpdated.emit(42, { status: "loading" }, { active: true }),
  "Firefox no longer has focus": (firefox) => firefox.setWindow({ id: 12, focused: false }),
  "the browser reports a different active tab at commit time": (firefox) =>
    firefox.setTab({ id: 43 }),
  "the prepared request has expired": (firefox) => firefox.advance(4001),
}

for (const [scenario, change] of Object.entries(changedOrigins)) {
  test(`desktop commit is rejected when ${scenario}`, async () => {
    // Arrange
    const firefox = createFirefox()
    await enableHandoff(firefox)
    assert.equal((await firefox.request("prepare")).ok, true)

    // Act
    await change(firefox)

    // Assert
    assert.equal((await firefox.request("commit")).ok, false)
    assert.deepEqual(firefox.nativeDeliveries, [])
  })
}

for (const [scenario, interrupt] of Object.entries({
  "the native port disconnects": (firefox) => firefox.ports.at(-1).disconnect(),
  "the request runs beyond its response budget": (firefox) => firefox.advance(1501),
  "the acknowledgement cannot be written": (firefox) => (firefox.ports.at(-1).closed = true),
})) {
  test(`no delivery starts when ${scenario} during document recheck`, async () => {
    // Arrange
    const firefox = createFirefox()
    await enableHandoff(firefox)
    assert.equal((await firefox.request("prepare")).ok, true)
    firefox.delayConfirmation()
    const pendingCommit = firefox.request("commit")
    await settled()

    // Act
    interrupt(firefox)
    firefox.finishConfirmation()
    await pendingCommit

    // Assert
    assert.deepEqual(firefox.nativeDeliveries, [])
    assert.ok(!firefox.controlReplies.some((reply) => reply.type === "committed" && reply.ok))
  })
}
