;(() => {
  let desktopCaptureId

  function invalidateDesktopCapture() {
    desktopCaptureId = undefined
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "capture-context") {
      reportDebug("capture:start")
      return Promise.resolve(captureContext())
    }
    if (message?.type === "notify") {
      showNotification(message.message)
    }
    if (message?.type === "capture-desktop-context") {
      if (!document.hasFocus()) {
        return Promise.resolve(null)
      }

      // This receipt belongs to this document and is invalid after even a brief departure.
      desktopCaptureId = message.id
      window.addEventListener("blur", invalidateDesktopCapture, { once: true })
      window.addEventListener("pagehide", invalidateDesktopCapture, { once: true })
      return Promise.resolve(captureContext())
    }
    if (message?.type === "confirm-desktop-document") {
      const isCurrent =
        desktopCaptureId !== undefined && desktopCaptureId === message.id && document.hasFocus()
      invalidateDesktopCapture()
      return Promise.resolve(isCurrent)
    }
  })
})()

function captureContext() {
  const selection = window.getSelection()
  const anchor = selection?.anchorNode?.parentElement?.closest?.("a[href]")
  reportDebug(
    selection?.toString().trim().length > 0
      ? "capture:selection-present"
      : "capture:selection-empty"
  )
  return {
    selectionText: ompSendContext.normalizeSelectionText(selection?.toString() ?? ""),
    linkUrl: anchor?.href,
    pageUrl: window.location.href,
    title: document.title,
    diffLocation: ompSendContext.extractGithubDiffLocation(document, selection),
  }
}

function reportDebug(event) {
  void browser.runtime.sendMessage({ type: "debug-event", event }).catch(() => {})
}

function showNotification(message) {
  const notification = document.createElement("div")
  notification.textContent = message
  notification.style.cssText =
    "box-sizing:border-box;position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow:auto;overflow-wrap:anywhere;padding:10px 14px;border-radius:6px;background:#24292f;color:#fff;font:13px system-ui,sans-serif;box-shadow:0 2px 8px #0006"
  document.body.append(notification)
  setTimeout(() => notification.remove(), 3500)
}
