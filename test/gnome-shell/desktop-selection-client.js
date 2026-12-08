import { SelectionCapture } from "../../gnome-shell/selection.js"

import { sendDesktopSelection } from "../../gnome-shell/send-desktop-selection.js"

const [workerDirectory, scenario] = ARGV
const selection = new SelectionCapture(workerDirectory)
const sent = []
let bridgeReads = 0
let focusChanged = false

const bridge = {
  async readState() {
    bridgeReads += 1
    if (scenario === "bridge-state-failure") throw new Error("private-bridge-token")
    if (scenario === "focus-changed") focusChanged = true

    return { token: "private-bridge-token" }
  },
  async send(_state, envelope) {
    sent.push(envelope)
    if (scenario === "bridge-send-failure") throw new Error("private-bridge-token")
  },
}

try {
  const delivered = await sendDesktopSelection({
    selection,
    bridge,
    sourceWindow: {
      get_title: () => "Private Document",
      get_pid: () => 123,
    },
    application: "org.gnome.TextEditor.desktop",
    isCurrent: () => !focusChanged,
    isSessionCurrent: () => true,
  })
  print(JSON.stringify({ delivered, bridgeReads, sent }))
} finally {
  selection.close()
}
