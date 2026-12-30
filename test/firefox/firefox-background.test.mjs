import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import vm from "node:vm"

const backgroundSource = await fs.readFile(
  new URL("../../firefox/background.js", import.meta.url),
  "utf8"
)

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

function createBackground({
  nativeResponse = { ok: true },
  nativeError,
  pageUrl = "https://github.com/org/repo/pull/42/files",
  clipboardApi = true,
  clipboardExec = true,
  contentReady: initialContentReady = true,
  injectionAllowed = true,
} = {}) {
  const events = {
    menuClicked: event(),
    browserAction: event(),
    messages: event(),
    commands: event(),
  }
  const messages = []
  const notifications = []
  const indicator = { icon: null, badgeText: "", badgeColor: undefined, title: "" }
  const logs = []
  let clipboardText = ""
  let textarea
  const delivered = []
  let contentReady = initialContentReady
  let injected = false
  const browser = {
    runtime: {
      onMessage: events.messages,
      sendNativeMessage: async (_host, envelope) => {
        delivered.push(envelope)
        if (nativeError) {
          throw nativeError
        }
        return nativeResponse
      },
      getManifest: () => ({ version: "1.7.1" }),
    },
    menus: {
      create() {},
      onClicked: events.menuClicked,
    },
    browserAction: {
      onClicked: events.browserAction,
      async setIcon({ path }) {
        indicator.icon = path
      },
      async setBadgeText({ text }) {
        indicator.badgeText = text
      },
      async setBadgeBackgroundColor({ color }) {
        indicator.badgeColor = color
      },
      async setTitle({ title }) {
        indicator.title = title
      },
    },
    commands: {
      onCommand: events.commands,
    },
    notifications: {
      async create(options) {
        notifications.push(options)
      },
    },
    tabs: {
      async query() {
        return [{ id: 42, url: pageUrl }]
      },
      async sendMessage(_tabId, message) {
        if (!contentReady) {
          throw new Error("No content script on this page")
        }
        messages.push(message)
        if (message.type === "capture-context") {
          return {
            selectionText: "const value = 1",
            pageUrl,
            title: pageUrl.includes("/pull/") ? "Test pull request" : "Test web page",
          }
        }
        return undefined
      },
      async executeScript() {
        if (!injectionAllowed) {
          throw new Error("Missing host permission for the tab")
        }
        injected = true
        contentReady = true
      },
    },
  }
  const navigator = {
    clipboard: {
      async writeText(text) {
        if (!clipboardApi) {
          throw new Error("Clipboard API unavailable")
        }
        clipboardText = text
      },
    },
  }
  const document = {
    body: { append() {} },
    createElement() {
      textarea = { style: {}, value: "", select() {}, remove() {} }
      return textarea
    },
    execCommand() {
      if (!clipboardExec) {
        return false
      }
      clipboardText = textarea.value
      return true
    },
  }

  vm.runInNewContext(backgroundSource, {
    navigator,
    document,
    browser,
    console: { info: (...args) => logs.push(args.join(" ")) },
    ompSendContext: {
      isSupportedGithubUrl: (value) => value.includes("/pull/"),
      isEligiblePageUrl: (value) => value.startsWith("http://") || value.startsWith("https://"),
      createEnvelope(capture) {
        return {
          prompt: `selected:${capture.selectionText}`,
          metadata: { url: capture.pageUrl, title: capture.title },
        }
      },
    },
    setTimeout,
    clearTimeout,
    Date,
  })

  return {
    messages,
    logs,
    notifications,
    indicator,
    events,
    get clipboardText() {
      return clipboardText
    },
    get injected() {
      return injected
    },
    delivered,
    async sendShortcut() {
      await events.commands.emit("send-context")
      await waitForDelivery()
    },
  }
}

async function startBackgroundWithDebug(options) {
  const background = createBackground(options)
  await background.events.messages.emit({ type: "toggle-debug" })
  return background
}

// The command and menu listeners launch delivery without returning its promise.
// All browser operations in this fixture settle through microtasks.
const waitForDelivery = () => new Promise((resolve) => setImmediate(resolve))

test("when the native host rejects delivery, Firefox tells the user that context was copied", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.equal(background.clipboardText, "selected:const value = 1")
  assert.ok(
    background.messages.some(
      (message) =>
        message.type === "notify" && message.message.includes("context copied to the clipboard")
    )
  )
})

test("when the bridge rejects delivery, Firefox records the reason in the debug log", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.ok(background.logs.some((entry) => entry.includes("native:failed:bridge-rejected")))
})

test("when the Clipboard API is available after native delivery fails, Firefox copies the exact prompt with it", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.equal(background.clipboardText, "selected:const value = 1")
  assert.ok(background.logs.some((entry) => entry.includes("clipboard:api-succeeded")))
})

test("when the Clipboard API is unavailable after native delivery fails, Firefox copies the exact prompt with execCommand", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
    clipboardApi: false,
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.equal(background.clipboardText, "selected:const value = 1")
  assert.ok(background.logs.some((entry) => entry.includes("clipboard:fallback-succeeded")))
})

test("when native delivery and both clipboard methods fail, Firefox reports failure rather than success", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
    clipboardApi: false,
    clipboardExec: false,
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.ok(
    background.messages.some(
      (message) =>
        message.type === "notify" &&
        message.message.includes("Unable to deliver context to OMP or the clipboard.")
    )
  )
  assert.equal(
    background.messages.some(
      (message) =>
        message.type === "notify" && message.message.includes("context copied to the clipboard")
    ),
    false
  )
})

test("when both clipboard methods fail, Firefox logs both failures before the terminal failure", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeResponse: { ok: false, error: "Invalid OMP bridge state" },
    clipboardApi: false,
    clipboardExec: false,
  })

  // Act
  await background.sendShortcut()

  // Assert
  const apiFailure = background.logs.findIndex((entry) => entry.includes("clipboard:api-failed"))
  const fallbackFailure = background.logs.findIndex((entry) =>
    entry.includes("clipboard:fallback-failed")
  )
  const terminalFailure = background.logs.findIndex((entry) => entry.includes("clipboard:failed"))
  assert.ok(apiFailure >= 0)
  assert.ok(fallbackFailure > apiFailure)
  assert.ok(terminalFailure > fallbackFailure)
})

test("when the native host error contains private details, Firefox records it without the path or token", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    nativeError: new Error("Native host failed at /home/test/secret Authorization: Bearer abc123"),
  })

  // Act
  await background.sendShortcut()

  // Assert
  const detail = background.logs.find((entry) => entry.includes("native:failure-detail:"))
  assert.match(detail, /native:failure-detail:Error: Native host failed at \[path\] \[redacted\]/)
  assert.equal(detail.includes("abc123"), false)
  assert.equal(detail.includes("/home/test"), false)
})

test("when native delivery succeeds, Firefox does not fall back", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({ nativeResponse: { ok: true } })

  // Act
  await background.sendShortcut()

  // Assert
  assert.ok(background.logs.some((entry) => entry.includes("native:succeeded")))
  assert.equal(
    background.messages.some((message) => message.type === "copy-context"),
    false
  )
  assert.equal(background.clipboardText, "")
})

test("when debug logging is on, Firefox reports an enabled state to the popup", async () => {
  // Arrange
  const { events } = await startBackgroundWithDebug()

  // Act
  const [state] = await events.messages.emit({ type: "get-debug-state" })

  // Assert
  assert.equal(state.enabled, true)
})

test("when the user enables debug logging, Firefox shows the debug icon and badge", async () => {
  // Arrange
  const { events, indicator } = createBackground()

  // Act
  await events.messages.emit({ type: "toggle-debug" })

  // Assert
  assert.equal(indicator.icon[48], "icons/icon-debug-48.png")
  assert.equal(indicator.badgeText, "!")
})

test("when debug logging is toggled off, Firefox returns to the normal toolbar icon", async () => {
  // Arrange
  const { events, indicator } = await startBackgroundWithDebug()

  // Act
  const [toggled] = await events.messages.emit({ type: "toggle-debug" })

  // Assert
  assert.equal(toggled.enabled, false)
  assert.equal(indicator.icon[48], "icons/icon-48.png")
})

test("when the user copies the debug log after turning logging off, the clipboard report includes source provenance", async () => {
  // Arrange
  const background = await startBackgroundWithDebug()
  await background.sendShortcut()
  await background.events.messages.emit({ type: "toggle-debug" })

  // Act
  const [copied] = await background.events.messages.emit({ type: "copy-debug-log" })

  // Assert
  assert.equal(copied.ok, true)
  assert.match(background.clipboardText, /Source commit: uncommitted/)
})

test("when neither clipboard method can copy the debug log, Firefox reports that the log could not be copied", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    clipboardApi: false,
    clipboardExec: false,
  })
  await background.sendShortcut()

  // Act
  const [copied] = await background.events.messages.emit({ type: "copy-debug-log" })

  // Assert
  assert.equal(copied.ok, false)
  assert.equal(copied.message, "Debug log could not be copied.")
})

test("when a web page already has capture content, Firefox sends context without injecting scripts", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({ pageUrl: "https://example.com/article" })

  // Act
  await background.sendShortcut()

  // Assert
  assert.equal(background.injected, false)
  assert.ok(background.messages.some((message) => message.type === "capture-context"))
  assert.ok(background.logs.some((entry) => entry.includes("native:succeeded")))
})

test("when a page lacks capture content and refuses injection, Firefox asks the user to reload", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    pageUrl: "https://example.com/article",
    contentReady: false,
    injectionAllowed: false,
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.ok(
    background.notifications.some((notification) =>
      notification.message.includes("reload the page")
    )
  )
})

test("when injection fails without a permissions API, the debug log records access and failure", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({
    pageUrl: "https://example.com/article",
    contentReady: false,
    injectionAllowed: false,
  })

  // Act
  await background.sendShortcut()

  // Assert
  assert.ok(background.logs.some((entry) => entry.includes("capture:host-access:unknown")))
  assert.ok(background.logs.some((entry) => entry.includes("capture:inject-failed:")))
})

test("when the context menu is used after the shortcut, Firefox next delivers the menu selection and page metadata", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({ pageUrl: "https://example.com/article" })
  await background.sendShortcut()

  // Act
  await background.events.menuClicked.emit(
    {
      menuItemId: "omp-send-context",
      pageUrl: "https://example.com/article",
      selectionText: "menu selection",
    },
    {
      id: 42,
      url: "https://example.com/article",
      title: "Test web page",
    }
  )
  await waitForDelivery()

  // Assert
  assert.deepEqual(background.delivered, [
    {
      prompt: "selected:const value = 1",
      metadata: { url: "https://example.com/article", title: "Test web page" },
    },
    {
      prompt: "selected:menu selection",
      metadata: { url: "https://example.com/article", title: "Test web page" },
    },
  ])
})

test("when the user invokes the shortcut on a blocked page, Firefox reports the restriction without attempting capture", async () => {
  // Arrange
  const background = await startBackgroundWithDebug({ pageUrl: "about:blank" })

  // Act
  await background.sendShortcut()

  // Assert
  assert.equal(background.injected, false)
  assert.equal(
    background.messages.some((message) => message.type === "capture-context"),
    false
  )
  assert.ok(
    background.messages.some(
      (message) =>
        message.type === "notify" && message.message.includes("Firefox blocks add-ons on this page")
    )
  )
  assert.ok(background.logs.some((entry) => entry.includes("shortcut:unsupported-page")))
})
