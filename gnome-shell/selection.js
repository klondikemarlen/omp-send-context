import Gio from "gi://Gio"
import GLib from "gi://GLib"

import { MAX_SELECTION_LENGTH } from "./selection-limits.js"

const CAPTURE_TIMEOUT_MS = 2500
const MAX_OUTPUT_LENGTH = 2 * 1024 * 1024

// The worker's stdout is not trusted to provide diagnostic text.
const WORKER_REFUSAL_REASONS = new Set([
  "invalid-request",
  "application-not-found",
  "ambiguous-application",
  "search-limit",
  "ambiguous-focus",
  "focused-text-not-found",
  "selection-unavailable",
  "selection-changed",
  "accessibility-error",
])

Gio._promisify(Gio.Subprocess.prototype, "communicate_utf8_async", "communicate_utf8_finish")

export class SelectionCapture {
  constructor(extensionPath) {
    this.workerPath = GLib.build_filenamev([extensionPath, "selection-worker.js"])
    this.jobs = new Set()
    this.closed = false
  }

  async capture(pid, title) {
    if (this.closed) return { reason: "capture-closed" }

    let process
    try {
      process = Gio.Subprocess.new(
        ["gjs", "-m", this.workerPath],
        Gio.SubprocessFlags.STDIN_PIPE |
          Gio.SubprocessFlags.STDOUT_PIPE |
          Gio.SubprocessFlags.STDERR_SILENCE
      )
    } catch {
      return { reason: "worker-start-failed" }
    }

    const cancellable = new Gio.Cancellable()
    const job = {
      process,
      cancellable,
    }
    this.jobs.add(job)

    let timeoutSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CAPTURE_TIMEOUT_MS, () => {
      timeoutSource = 0
      cancelCaptureJob(job)
      return GLib.SOURCE_REMOVE
    })

    let response
    try {
      const request = { pid, title }
      response = await process.communicate_utf8_async(
        `${JSON.stringify(request)}\n`,
        job.cancellable
      )
    } catch {
      response = null
    } finally {
      if (timeoutSource) GLib.Source.remove(timeoutSource)
      this.jobs.delete(job)
    }

    if (!timeoutSource) return { reason: "worker-timeout" }
    if (this.closed) return { reason: "capture-closed" }
    if (!response || !process.get_successful()) return { reason: "worker-process-failed" }

    const [stdout] = response
    return parseWorkerOutput(stdout)
  }

  close() {
    this.closed = true

    for (const job of this.jobs) {
      cancelCaptureJob(job)
    }
  }
}

function cancelCaptureJob({ process, cancellable }) {
  process.force_exit()
  cancellable.cancel()
}

function parseWorkerOutput(stdout) {
  if (typeof stdout !== "string" || stdout.length > MAX_OUTPUT_LENGTH) {
    return { reason: "invalid-worker-output" }
  }

  let output
  try {
    output = JSON.parse(stdout)
  } catch {
    return { reason: "invalid-worker-output" }
  }

  if (
    WORKER_REFUSAL_REASONS.has(output?.reason) &&
    output.text === undefined &&
    output.truncated === undefined
  ) {
    return { reason: output.reason }
  }
  if (
    output?.reason === undefined &&
    typeof output?.truncated === "boolean" &&
    typeof output?.text === "string" &&
    output.text.length <= MAX_SELECTION_LENGTH &&
    output.text.trim()
  ) {
    return { text: output.text, truncated: output.truncated }
  }

  return { reason: "invalid-worker-output" }
}
