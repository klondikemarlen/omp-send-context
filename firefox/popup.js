const debugButton = document.querySelector("#debug")
const loggingState = document.querySelector("#logging-state")
const copyButton = document.querySelector("#copy")
const status = document.querySelector("#status")
const version = document.querySelector("#version")

async function send(message) {
  return browser.runtime.sendMessage(message)
}

function renderLoggingState(enabled) {
  loggingState.textContent = enabled ? "On" : "Off"
  debugButton.textContent = enabled ? "Disable logging" : "Enable logging"
  debugButton.setAttribute("aria-pressed", String(enabled))
  status.textContent = ""
}

debugButton.addEventListener("click", async () => {
  const result = await send({ type: "toggle-debug" })
  renderLoggingState(result.enabled)
})

copyButton.addEventListener("click", async () => {
  const result = await send({ type: "copy-debug-log" })
  status.textContent = result.ok
    ? "Debug log copied."
    : (result.message ?? "Unable to copy the log.")
})

version.textContent = `v${browser.runtime.getManifest().version}`
send({ type: "get-debug-state" })
  .then((result) => renderLoggingState(result.enabled))
  .catch(() => {
    status.textContent = "Unable to read the logging state."
  })
