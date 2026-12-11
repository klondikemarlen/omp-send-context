import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { clipSelection, MAX_SELECTION_LENGTH } from "#root/gnome-shell/selection-limits.js"

const workerPath = fileURLToPath(import.meta.resolve("#root/gnome-shell/selection-worker.js"))
const workerSource = await readFile(workerPath, "utf8")
const runWorker = Function(
  "Atspi",
  "Gio",
  "GioUnix",
  "clipSelection",
  "MAX_SELECTION_LENGTH",
  "print",
  workerSource.replace(/^import .*$/gm, "")
)

const WINDOW_TITLE = "Selected window"
const WINDOW_PID = 123
const StateType = {
  ACTIVE: "active",
  DEFUNCT: "defunct",
  EXPANDED: "expanded",
  FOCUSED: "focused",
  MANAGES_DESCENDANTS: "manages-descendants",
  SELECTABLE: "selectable",
  SELECTED: "selected",
}
const Role = {
  DIALOG: "dialog",
  DOCUMENT_TEXT: "document text",
  FRAME: "frame",
  MENU: "menu",
  MENU_BAR: "menu bar",
  PARAGRAPH: "paragraph",
  PASSWORD_TEXT: "password text",
  WINDOW: "window",
}

function accessible({
  role,
  states = [],
  liveStates = states,
  children = [],
  textInterface = null,
  childCount = children.length,
  name = "",
  pid = WINDOW_PID,
}) {
  const node = {
    parent: null,
    liveStates,
    get_process_id: () => pid,
    get_role: () => role,
    get_name: () => name,
    get_text_iface: () => textInterface,
    get_child_count: () => childCount,
    get_child_at_index: (index) => children[index],
    get_parent: () => node.parent,
    get_state_set: () => ({ contains: (state) => states.includes(state) }),
    clear_cache_single() {
      states = node.liveStates
    },
  }

  for (const child of children) child.parent = node

  return node
}

class SelectionText {
  constructor({ text, ranges, onCaretRead, onRead }) {
    this.text = text
    this.ranges = ranges
    this.onCaretRead = onCaretRead
    this.onRead = onRead
    this.reads = 0
  }

  get_caret_offset() {
    return this.onCaretRead?.() ?? -1
  }

  get_n_selections() {
    return this.ranges.length
  }

  get_selection(index) {
    const range = this.ranges[index]
    if (!range) return null

    return { start_offset: range[0], end_offset: range[1] }
  }

  get_text(start, end) {
    this.onRead?.(this, ++this.reads)
    return Array.from(this.text).slice(start, end).join("")
  }
}

function selectedText({ text, ranges, onCaretRead, onRead, nodeOptions }) {
  const textInterface = new SelectionText({ text, ranges, onCaretRead, onRead })
  return accessible({
    role: "text",
    states: [StateType.FOCUSED],
    ...nodeOptions,
    textInterface,
  })
}

function captureSelection(children) {
  const frame = accessible({
    role: Role.FRAME,
    name: WINDOW_TITLE,
    states: [StateType.ACTIVE],
    children,
  })
  const application = accessible({
    role: "application",
    children: [frame],
  })
  application.set_cache_mask = () => {}
  const desktop = accessible({
    role: "desktop",
    children: [application],
  })
  const Atspi = {
    init() {},
    exit() {},
    set_timeout() {},
    Cache: { DEFAULT: 127, PARENT: 1 },
    StateType,
    Text: SelectionText,
    Role,
    get_desktop: () => desktop,
  }
  const requestLine = JSON.stringify({ pid: WINDOW_PID, title: WINDOW_TITLE })
  const Gio = {
    DataInputStream: class {
      read_line_utf8() {
        return [requestLine]
      }
    },
  }
  const GioUnix = { InputStream: class {} }
  let result
  runWorker(Atspi, Gio, GioUnix, clipSelection, MAX_SELECTION_LENGTH, (value) => {
    result = JSON.parse(value)
  })
  return result
}

test("when a caret query exposes Writer paragraph focus beside large closed menus, only the selected range is returned", () => {
  // Arrange
  const closedMenu = accessible({
    role: Role.MENU,
    states: [StateType.SELECTABLE],
    childCount: 600,
  })
  const menuBar = accessible({
    role: Role.MENU_BAR,
    children: [closedMenu],
  })
  const paragraph = selectedText({
    text: "ALPHA capture selected OMEGA",
    ranges: [[6, 22]],
    onCaretRead() {
      paragraph.liveStates = [StateType.FOCUSED]
      return 22
    },
    nodeOptions: {
      role: Role.PARAGRAPH,
      states: [],
    },
  })
  const document = accessible({
    role: Role.DOCUMENT_TEXT,
    states: [StateType.MANAGES_DESCENDANTS],
    children: [paragraph],
  })

  // Act
  const result = captureSelection([menuBar, document])

  // Assert
  assert.deepEqual(result, {
    text: "capture selected",
    truncated: false,
  })
})

test("when Writer advertises the identical accessibility branch twice, one selected range is returned", () => {
  // Arrange
  const paragraph = selectedText({ text: "prefix selected suffix", ranges: [[7, 15]] })
  const documentChrome = Array.from({ length: 250 }, () => accessible({ role: "label" }))
  const contentPanel = accessible({
    role: "panel",
    children: [paragraph, ...documentChrome],
  })

  // Act
  const result = captureSelection([contentPanel, contentPanel])

  // Assert
  assert.deepEqual(result, {
    text: "selected",
    truncated: false,
  })
})

test("when repeated accessibility links exceed the search budget, identical nodes do not bypass the limit", () => {
  // Arrange
  const paragraph = selectedText({ text: "private", ranges: [[0, 7]] })
  const repeatedLinks = Array(499).fill(paragraph)

  // Act
  const result = captureSelection(repeatedLinks)

  // Assert
  assert.deepEqual(result, { reason: "search-limit" })
})

test("when a menu opens during capture and the paragraph still claims focus, the selected text is refused", () => {
  // Arrange
  const menu = accessible({
    role: Role.MENU,
    states: [StateType.SELECTABLE],
    childCount: 600,
  })
  const menuBar = accessible({
    role: Role.MENU_BAR,
    children: [menu],
  })
  const paragraph = selectedText({
    text: "private",
    ranges: [[0, 7]],
    onRead() {
      menu.liveStates = [StateType.SELECTABLE, StateType.SELECTED]
    },
  })

  // Act
  const result = captureSelection([menuBar, paragraph])

  // Assert
  assert.deepEqual(result, { reason: "ambiguous-focus" })
})

test("when eligible content exceeds the search budget, an earlier candidate is not returned", () => {
  // Arrange
  const paragraph = selectedText({ text: "private", ranges: [[0, 7]] })
  const panel = accessible({ role: "panel", childCount: 500 })

  // Act
  const result = captureSelection([paragraph, panel])

  // Assert
  assert.deepEqual(result, { reason: "search-limit" })
})

test("when a later branch reports a child that cannot be read, the worker refuses the earlier focused selection", () => {
  // Arrange
  const paragraph = selectedText({
    text: "private",
    ranges: [[0, 7]],
  })
  const incompletePanel = accessible({
    role: "panel",
    childCount: 1,
  })

  // Act
  const result = captureSelection([paragraph, incompletePanel])

  // Assert
  assert.deepEqual(result, {
    reason: "accessibility-error",
  })
})

test("when an unfocused Writer paragraph retains a caret and selection, the worker returns no text", () => {
  // Arrange
  const paragraph = selectedText({
    text: "private",
    ranges: [[0, 7]],
    onCaretRead: () => 7,
    nodeOptions: { role: Role.PARAGRAPH, states: [] },
  })
  const document = accessible({
    role: Role.DOCUMENT_TEXT,
    states: [StateType.MANAGES_DESCENDANTS],
    children: [paragraph],
  })

  // Act
  const result = captureSelection([document])

  // Assert
  assert.deepEqual(result, { reason: "focused-text-not-found" })
})

test("when a candidate moves to a different window during capture, its text is refused", () => {
  // Arrange
  const otherFrame = accessible({ role: Role.FRAME, name: "Other window" })
  const paragraph = selectedText({
    text: "private",
    ranges: [[0, 7]],
    onRead() {
      paragraph.parent = otherFrame
    },
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, { reason: "selection-changed" })
})

test("when an accessibility error contains document data, only the fixed reason is returned", () => {
  // Arrange
  const paragraph = selectedText({
    text: "private",
    ranges: [[0, 7]],
    onRead() {
      throw new Error("Failed to read private document text")
    },
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, { reason: "accessibility-error" })
})

test("when selected text is replaced and selection collapses during capture, replacement text is not returned", () => {
  // Arrange
  const paragraph = selectedText({
    text: "public",
    ranges: [[0, 6]],
    onRead(selection) {
      selection.text = "secret"
      selection.ranges = []
    },
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, { reason: "selection-changed" })
})

test("when text changes at unchanged selected offsets, an inconsistent capture is rejected", () => {
  // Arrange
  const paragraph = selectedText({
    text: "public",
    ranges: [[0, 6]],
    onRead(selection, read) {
      if (read === 2) selection.text = "secret"
    },
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, { reason: "selection-changed" })
})

test("when an exact-limit range leaves more selected text, the worker flags truncation without adding text", () => {
  // Arrange
  const limit = 128 * 1024
  const boundedText = "a".repeat(limit)
  const paragraph = selectedText({
    text: `${boundedText}second`,
    ranges: [
      [0, limit],
      [limit, limit + 6],
    ],
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, {
    text: boundedText,
    truncated: true,
  })
})

test("when all selected text fits exactly at the limit, the worker does not flag truncation", () => {
  // Arrange
  const limit = 128 * 1024
  const boundedText = "a".repeat(limit)
  const paragraph = selectedText({
    text: boundedText,
    ranges: [[0, limit]],
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, {
    text: boundedText,
    truncated: false,
  })
})

test("when the handoff limit falls inside an emoji, the worker omits the whole emoji", () => {
  // Arrange
  const limit = 128 * 1024
  const boundedText = "a".repeat(limit - 1)
  const paragraph = selectedText({
    text: `${boundedText}🙂`,
    ranges: [[0, limit]],
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, {
    text: boundedText,
    truncated: true,
  })
})

test("when a later range cannot fit its first character, the worker omits its separator", () => {
  // Arrange
  const limit = 128 * 1024
  const boundedText = "a".repeat(limit - 2)
  const paragraph = selectedText({
    text: `${boundedText}🙂`,
    ranges: [
      [0, limit - 2],
      [limit - 2, limit - 1],
    ],
  })

  // Act
  const result = captureSelection([paragraph])

  // Assert
  assert.deepEqual(result, {
    text: boundedText,
    truncated: true,
  })
})
