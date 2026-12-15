import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

import { createEnvelope } from "#root/gnome-shell/context.js"

const workerPath =
  process.env.OMP_SELECTION_WORKER ??
  new URL(import.meta.resolve("#root/gnome-shell/selection-worker.js"))
const workerSource = await readFile(workerPath, "utf8")

const runWorker = Function(
  "Atspi",
  "Gio",
  "GioUnix",
  "System",
  "print",
  workerSource.replace(/^import .*$/gm, "")
)

function captureSelection({ text, ranges, beforeTextRead }) {
  const state = {
    text,
    ranges,
  }
  let textReadCount = 0
  const textNode = {
    get_process_id: () => 123,
    get_state_set: () => ({
      contains: (value) => value === "focused",
    }),
    get_role: () => "text",
    get_text_iface: () => textNode,
    get_child_count: () => 0,
  }
  const frame = {
    get_process_id: () => 123,
    get_state_set: () => ({
      contains: (value) => value === "active",
    }),
    get_role: () => "frame",
    get_name: () => "Selected window",
    get_child_count: () => 1,
    get_child_at_index: () => textNode,
  }
  const application = {
    get_process_id: () => 123,
    get_state_set: () => ({
      contains: () => false,
    }),
    get_role: () => "application",
    set_cache_mask: () => {},
    get_child_count: () => 1,
    get_child_at_index: () => frame,
  }
  const Atspi = {
    init: () => {},
    exit: () => {},
    set_timeout: () => {},
    Cache: { NONE: 0 },
    StateType: { DEFUNCT: "defunct", FOCUSED: "focused", ACTIVE: "active" },
    Role: { PASSWORD_TEXT: "password", FRAME: "frame", DIALOG: "dialog", WINDOW: "window" },
    get_desktop: () => ({
      get_child_count: () => 1,
      get_child_at_index: () => application,
    }),
    Text: {
      prototype: {
        get_n_selections() {
          return state.ranges.length
        },
        get_selection(index) {
          const range = state.ranges[index]
          if (!range) return range

          return {
            start_offset: range[0],
            end_offset: range[1],
          }
        },
        get_text(start, end) {
          textReadCount += 1
          beforeTextRead?.(state, textReadCount)
          return state.text.slice(start, end)
        },
      },
    },
  }
  const Gio = {
    DataInputStream: class {
      read_line_utf8() {
        const request = {
          pid: 123,
          title: "Selected window",
        }
        return [JSON.stringify(request)]
      }
    },
  }
  const GioUnix = {
    InputStream: class {},
  }
  const System = {
    exit: () => {},
  }

  let result
  runWorker(Atspi, Gio, GioUnix, System, (line) => {
    result = JSON.parse(line)
  })

  return result
}

test("when selected text is replaced and selection collapses during capture, replacement text is not returned", () => {
  // Arrange
  const input = {
    text: "public",
    ranges: [[0, 6]],
    beforeTextRead(state) {
      state.text = "secret"
      state.ranges = []
    },
  }

  // Act
  const result = captureSelection(input)

  // Assert
  assert.deepEqual(result, { error: "unavailable" })
})

test("when selected text changes but its offsets stay the same, capture is rejected", () => {
  // Arrange
  const input = {
    text: "public",
    ranges: [[0, 6]],
    beforeTextRead(state, readCount) {
      if (readCount === 2) {
        state.text = "secret"
      }
    },
  }

  // Act
  const result = captureSelection(input)

  // Assert
  assert.deepEqual(result, { error: "unavailable" })
})

test("when the first range fills the capture limit, the handoff marks omitted selected text", () => {
  // Arrange
  const captureLimit = 128 * 1024
  const input = {
    text: `${"a".repeat(captureLimit)}second`,
    ranges: [
      [0, captureLimit],
      [captureLimit, captureLimit + 6],
    ],
  }

  // Act
  const result = captureSelection(input)
  const envelope = createEnvelope({
    selectionText: result.text,
    application: "org.gnome.TextEditor.desktop",
    windowTitle: "Selected window",
  })

  // Assert
  assert.match(envelope.prompt, /\[selection truncated\]/)
  assert.doesNotMatch(envelope.prompt, /second/)
})
