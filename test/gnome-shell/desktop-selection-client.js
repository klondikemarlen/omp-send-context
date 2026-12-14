import { SelectionCapture } from "../../gnome-shell/selection.js"

import sendDesktopSelection from "../../gnome-shell/send-desktop-selection.js"

const [workerDirectory, faultsJson] = ARGV
const { focusChangesDuringRead, bridgeReadError, bridgeSendError } = JSON.parse(faultsJson)

const selection = new SelectionCapture(workerDirectory)
const sent = []
let bridgeReads = 0
let hasFocus = true

const bridge = {
  async readState() {
    bridgeReads += 1
    if (bridgeReadError) throw new Error(bridgeReadError)
    if (focusChangesDuringRead) hasFocus = false

    return { token: "private-bridge-token" }
  },
  async send(_state, envelope) {
    sent.push(envelope)
    if (bridgeSendError) throw new Error(bridgeSendError)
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
    isCurrent: () => hasFocus,
    isSessionCurrent: () => true,
  })
  print(JSON.stringify({ delivered, bridgeReads, sent }))
} finally {
  selection.close()
}
