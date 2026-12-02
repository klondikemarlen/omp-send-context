/* global deliver, errorMessage, notify, ompSendContext */

const DESKTOP_HOST_NAME = "omp_send_context_desktop"
const DESKTOP_OPT_IN_KEY = "desktop-handoff-enabled"
const DESKTOP_REQUEST_BUDGET_MS = 1500 // Leave time for transport within the host's two seconds.
const PREPARED_CONTEXT_LIFETIME_MS = 4000
const TOP_FRAME = { frameId: 0 }
const DESKTOP_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

let desktopSession
let desktopCapture

const desktopSupported = browser.runtime.getPlatformInfo().then(({ os }) => os === "linux")
desktopSupported.then((supported) => {
  if (supported && isDesktopOptedIn()) connectDesktopHost()
})

browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.url !== browser.runtime.getURL("popup.html")) return

  switch (message?.type) {
    case "get-desktop-handoff":
    case "set-desktop-handoff":
    case "reconnect-desktop-handoff":
      return updateDesktopHost(message)
  }
})

async function updateDesktopHost(message) {
  const supported = await desktopSupported
  if (!supported) {
    return { supported: false }
  }

  if (message.type === "set-desktop-handoff" && typeof message.enabled === "boolean") {
    if (message.enabled) {
      localStorage.setItem(DESKTOP_OPT_IN_KEY, "yes")
      connectDesktopHost()
    } else {
      localStorage.removeItem(DESKTOP_OPT_IN_KEY)
      disconnectDesktopHost()
    }
  } else if (message.type === "reconnect-desktop-handoff" && isDesktopOptedIn()) {
    disconnectDesktopHost()
    connectDesktopHost()
  }

  return { supported, enabled: isDesktopOptedIn(), connected: Boolean(desktopSession) }
}

function isDesktopOptedIn() {
  return localStorage.getItem(DESKTOP_OPT_IN_KEY) === "yes"
}

function connectDesktopHost() {
  if (desktopSession) return

  let port
  try {
    port = browser.runtime.connectNative(DESKTOP_HOST_NAME)
  } catch {
    return // Leave the preference on and let the user reconnect after installing the host.
  }

  // The native host owns GNOME authentication. Only this port can request capture or delivery.
  const session = { port, seenIds: new Set() }
  desktopSession = session
  port.onMessage.addListener((message) => {
    handleDesktopRequest(session, message)
  })
  port.onDisconnect.addListener(() => {
    if (desktopSession !== session) return

    desktopSession = undefined
    discardDesktopCapture()
    browser.runtime.sendMessage({ type: "desktop-handoff-changed" }).catch(() => {})
  })
}

function disconnectDesktopHost() {
  const session = desktopSession
  desktopSession = undefined
  discardDesktopCapture()
  session?.port.disconnect()
}

async function handleDesktopRequest(session, message) {
  if (desktopSession !== session || !isDesktopRequest(message)) return

  const { id, type } = message
  if (type === "prepare") {
    const ready = await prepareDesktopCapture(session, id)
    replyToDesktopHost(session, { type: "prepared", id, ok: ready })
  } else if (!(await commitDesktopCapture(session, id))) {
    replyToDesktopHost(session, { type: "committed", id, ok: false })
  }
}

function isDesktopRequest(message) {
  return (
    (message?.type === "prepare" || message?.type === "commit") &&
    typeof message.id === "string" &&
    message.id.length === 36 &&
    DESKTOP_REQUEST_ID.test(message.id)
  )
}

function replyToDesktopHost(session, reply) {
  if (desktopSession !== session) {
    return false
  }

  try {
    session.port.postMessage(reply)
    return true
  } catch {
    disconnectDesktopHost()
    browser.runtime.sendMessage({ type: "desktop-handoff-changed" }).catch(() => {})
    return false
  }
}

function scheduleDesktopCaptureExpiration(capture, deadline) {
  clearTimeout(capture.expiration)
  capture.deadline = deadline
  capture.expiration = setTimeout(
    () => discardDesktopCapture(capture),
    deadline - performance.now()
  )
}

function discardDesktopCapture(capture = desktopCapture) {
  if (!capture || capture !== desktopCapture) return

  desktopCapture = undefined
  clearTimeout(capture.expiration)
  capture.envelope = undefined
  capture.url = undefined
}

function isDesktopCaptureCurrent(session, capture) {
  return (
    desktopSession === session && desktopCapture === capture && performance.now() < capture.deadline
  )
}

async function prepareDesktopCapture(session, id) {
  if (session.seenIds.has(id)) {
    return false
  }

  session.seenIds.add(id)
  if (desktopCapture) {
    return false
  }

  const capture = { id, phase: "capturing" }
  desktopCapture = capture
  scheduleDesktopCaptureExpiration(capture, performance.now() + DESKTOP_REQUEST_BUDGET_MS)
  try {
    const tab = await findFocusedDesktopTab(capture)
    if (!isDesktopCaptureCurrent(session, capture) || !isEligibleDesktopTab(tab)) {
      return false
    }

    capture.tabId = tab.id
    capture.url = tab.url
    const pageContext = await browser.tabs.sendMessage(
      tab.id,
      { type: "capture-desktop-context", id },
      TOP_FRAME
    )
    if (!isDesktopCaptureCurrent(session, capture) || pageContext?.pageUrl !== capture.url) {
      return false
    }

    capture.envelope = ompSendContext.createEnvelope(pageContext)
    if (!isDesktopCaptureCurrent(session, capture)) {
      return false
    }
    scheduleDesktopCaptureExpiration(capture, performance.now() + PREPARED_CONTEXT_LIFETIME_MS)
    capture.phase = "prepared"
    return true
  } catch {
    return false
  } finally {
    if (capture.phase !== "prepared") discardDesktopCapture(capture)
  }
}

async function commitDesktopCapture(session, id) {
  const capture = desktopCapture
  if (capture?.id !== id || capture.phase !== "prepared") {
    session.seenIds.add(id)
    return false
  }

  capture.phase = "committing"
  scheduleDesktopCaptureExpiration(
    capture,
    Math.min(capture.deadline, performance.now() + DESKTOP_REQUEST_BUDGET_MS)
  )
  try {
    if (!isDesktopCaptureCurrent(session, capture)) {
      return false
    }

    const tab = await findFocusedDesktopTab(capture)
    if (
      !isDesktopCaptureCurrent(session, capture) ||
      !isEligibleDesktopTab(tab) ||
      tab.id !== capture.tabId ||
      tab.url !== capture.url
    ) {
      return false
    }

    const isSameDocument = await browser.tabs.sendMessage(
      tab.id,
      { type: "confirm-desktop-document", id },
      TOP_FRAME
    )
    if (isSameDocument !== true || !isDesktopCaptureCurrent(session, capture)) {
      return false
    }

    const { envelope, tabId } = capture
    discardDesktopCapture(capture)
    if (!replyToDesktopHost(session, { type: "committed", id, ok: true })) {
      return false
    }

    deliver(envelope, tabId).catch((error) => notify(tabId, errorMessage(error)))
    return true
  } catch {
    return false
  } finally {
    discardDesktopCapture(capture)
  }
}

async function findFocusedDesktopTab(capture) {
  const window = await browser.windows.getLastFocused()
  if (!window.focused || window.id === undefined) {
    return undefined
  }

  if (capture.windowId !== undefined && capture.windowId !== window.id) {
    return undefined
  }

  capture.windowId = window.id
  const [tab] = await browser.tabs.query({ active: true, windowId: window.id })
  return tab
}

function isEligibleDesktopTab(tab) {
  return (
    tab?.id !== undefined &&
    tab.status !== "loading" &&
    ompSendContext.isEligiblePageUrl(tab.url ?? "")
  )
}

browser.windows.onFocusChanged.addListener(() => discardDesktopCapture())
browser.tabs.onActivated.addListener(({ windowId }) => {
  if (desktopCapture?.windowId === undefined || desktopCapture.windowId === windowId) {
    discardDesktopCapture()
  }
})
browser.tabs.onUpdated.addListener(
  (tabId, changes, tab) => {
    const capture = desktopCapture
    if (!capture || (changes.status !== "loading" && changes.url === undefined)) return

    const mayBeCapturedTab =
      capture.tabId === undefined &&
      tab.active &&
      (capture.windowId === undefined || capture.windowId === tab.windowId)
    if (capture.tabId === tabId || mayBeCapturedTab) {
      discardDesktopCapture()
    }
  },
  { properties: ["status", "url"] }
)
browser.tabs.onRemoved.addListener((tabId) => {
  if (desktopCapture?.tabId === tabId) discardDesktopCapture()
})
browser.tabs.onDetached.addListener((tabId) => {
  if (desktopCapture?.tabId === tabId) discardDesktopCapture()
})
