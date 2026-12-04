import { constants, writeFileSync } from "node:fs"
import { isatty } from "node:tty"

let isExitResetRegistered = false

export function enableTerminalFocusReports() {
  if (!writeFocusMode("\x1b[?1004h") || isExitResetRegistered) return

  // DEC mode 1004 is shared by the TUI and extensions. Unsubscribing from
  // focus input must not turn it off for the rest of the live OMP process.
  isExitResetRegistered = true
  process.once("exit", () => writeFocusMode("\x1b[?1004l"))
}

function writeFocusMode(sequence) {
  if (!isatty(0)) return false

  try {
    // OMP can redirect stdout to its log while it owns the terminal.
    writeFileSync("/dev/tty", sequence, { flag: constants.O_WRONLY | constants.O_NONBLOCK })
    return true
  } catch {
    // There may be no controlling terminal, or it may have gone away.
    return false
  }
}
