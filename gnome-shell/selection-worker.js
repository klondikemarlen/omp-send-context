import Atspi from "gi://Atspi?version=2.0"
import Gio from "gi://Gio"
import GioUnix from "gi://GioUnix"

import { MAX_SELECTION_LENGTH } from "./selection-limits.js"

const MAX_NODES = 500
const MAX_RANGES = 16

// GJS exposes Accessible methods with the same names as the Text methods.
const Text = Atspi.Text.prototype

class CaptureRefusal extends Error {}

print(JSON.stringify(captureSelection()))

function captureSelection() {
  try {
    const request = readRequest()
    Atspi.set_timeout(250, 1000)
    Atspi.init()

    try {
      const application = findApplication(request.pid)

      // Structural caching avoids synchronous state fetches on every chrome node.
      // Parent links are read live when rechecking the selected accessible's window.
      application.set_cache_mask(Atspi.Cache.DEFAULT & ~Atspi.Cache.PARENT)

      const target = findFocusedText(application, request)
      requireCurrentTarget(target, request)
      const selection = readStableSelection(target.focused.node.get_text_iface())
      requireCurrentTarget(target, request)

      return selection
    } finally {
      Atspi.exit()
    }
  } catch (error) {
    if (error instanceof CaptureRefusal) return { reason: error.message }

    return { reason: "accessibility-error" }
  }
}

function readRequest() {
  const stdin = new GioUnix.InputStream({ fd: 0 })
  const input = new Gio.DataInputStream({ base_stream: stdin })
  const [line] = input.read_line_utf8(null)
  let request
  try {
    request = JSON.parse(line)
  } catch {
    throw new CaptureRefusal("invalid-request")
  }

  const { pid, title } = request ?? {}
  if (!Number.isSafeInteger(pid) || pid <= 0 || typeof title !== "string" || title.length > 4096) {
    throw new CaptureRefusal("invalid-request")
  }

  return { pid, title }
}

function findApplication(pid) {
  const desktop = Atspi.get_desktop(0)
  const childCount = desktop.get_child_count()
  let application

  for (let index = 0; index < childCount; index++) {
    const candidate = desktop.get_child_at_index(index)
    if (candidate?.get_process_id() !== pid) continue
    if (application) throw new CaptureRefusal("ambiguous-application")

    application = candidate
  }
  if (!application) throw new CaptureRefusal("application-not-found")

  return application
}

function findFocusedText(application, { pid, title }) {
  const applicationEntry = makeSearchEntry(application, null, null)
  const pending = [applicationEntry]
  const queuedParents = new Map([[application, null]])
  const menuGuards = []
  let activeWindow
  let focused
  let remainingLinks = MAX_NODES - 1

  while (pending.length > 0) {
    const entry = pending.pop()
    const { node, parent } = entry
    if (node.get_process_id() !== pid) continue

    // Writer exposes its focused paragraph below a managed document. The bulk
    // cache does not consistently carry the live focus state of managed children.
    if (parent?.managesDescendants) node.clear_cache_single()

    const states = node.get_state_set()
    if (states.contains(Atspi.StateType.DEFUNCT)) continue

    entry.role = node.get_role()
    if (entry.role === Atspi.Role.PASSWORD_TEXT) continue

    if (isWindowRole(entry.role)) {
      if (!states.contains(Atspi.StateType.ACTIVE) || node.get_name() !== title) continue
      if (activeWindow) throw new CaptureRefusal("ambiguous-focus")

      activeWindow = entry
      entry.window = entry
    }

    if (entry.window && shouldSkipMenuItems(entry, states, menuGuards)) continue

    if (entry.window && hasFocusedText(entry, states)) {
      if (focused) throw new CaptureRefusal("ambiguous-focus")

      focused = entry
    }

    entry.managesDescendants = states.contains(Atspi.StateType.MANAGES_DESCENDANTS)
    remainingLinks -= queueUniqueChildren(entry, pending, queuedParents, remainingLinks)
  }
  if (!focused) throw new CaptureRefusal("focused-text-not-found")

  return { focused, menuGuards }
}

function hasFocusedText(entry, states) {
  const { node, parent, role } = entry
  if (states.contains(Atspi.StateType.FOCUSED)) return Boolean(node.get_text_iface())
  if (role !== Atspi.Role.PARAGRAPH || parent?.role !== Atspi.Role.DOCUMENT_TEXT) return false
  if (!parent.managesDescendants) return false

  const text = node.get_text_iface()
  if (!text) return false

  // Writer lazily initializes the accessible paragraph's cursor metadata when
  // the offset is queried. A caret alone is not proof that the widget has focus.
  if (Text.get_caret_offset.call(text) < 0) return false

  node.clear_cache_single()
  const currentStates = node.get_state_set()
  return (
    currentStates.contains(Atspi.StateType.FOCUSED) &&
    !currentStates.contains(Atspi.StateType.DEFUNCT)
  )
}

function makeSearchEntry(node, parent, window) {
  return { node, parent, window, role: null, managesDescendants: false }
}

function queueUniqueChildren(parent, pending, queuedParents, remainingLinks) {
  const childCount = parent.node.get_child_count()
  if (childCount > remainingLinks) throw new CaptureRefusal("search-limit")
  if (childCount < 0) throw new CaptureRefusal("accessibility-error")

  for (let index = childCount - 1; index >= 0; index--) {
    const child = parent.node.get_child_at_index(index)
    if (!child) throw new CaptureRefusal("accessibility-error")

    // Writer can list the same accessible twice beneath the same parent.
    // Only identical objects with the same live parent are aliases; every
    // child link still counts against the search budget.
    if (queuedParents.has(child)) {
      if (queuedParents.get(child) !== parent.node || child.get_parent() !== parent.node) {
        throw new CaptureRefusal("ambiguous-focus")
      }
      continue
    }

    queuedParents.set(child, parent.node)
    pending.push(makeSearchEntry(child, parent, parent.window))
  }

  return childCount
}

function isWindowRole(role) {
  return role === Atspi.Role.FRAME || role === Atspi.Role.DIALOG || role === Atspi.Role.WINDOW
}

function shouldSkipMenuItems(entry, states, menuGuards) {
  if (entry.role === Atspi.Role.MENU_BAR) {
    requireInactiveMenu(states)
    menuGuards.push(entry)
    return false
  }
  if (entry.role !== Atspi.Role.MENU || entry.parent.role !== Atspi.Role.MENU_BAR) return false
  if (!states.contains(Atspi.StateType.SELECTABLE)) return false

  // Writer exposes both GTK and document-side menu trees, including hundreds
  // of items in closed menus. An open menu can leave the paragraph FOCUSED.
  requireInactiveMenu(states)
  menuGuards.push(entry)
  return true
}

function requireInactiveMenu(states) {
  if (
    states.contains(Atspi.StateType.SELECTED) ||
    states.contains(Atspi.StateType.FOCUSED) ||
    states.contains(Atspi.StateType.EXPANDED) ||
    states.contains(Atspi.StateType.ACTIVE) ||
    states.contains(Atspi.StateType.DEFUNCT)
  ) {
    throw new CaptureRefusal("ambiguous-focus")
  }
}

function requireCurrentTarget({ focused, menuGuards }, { pid, title }) {
  for (const menu of menuGuards) {
    menu.node.clear_cache_single()
    const states = menu.node.get_state_set()
    requireInactiveMenu(states)
    if (menu.role === Atspi.Role.MENU && !states.contains(Atspi.StateType.SELECTABLE)) {
      throw new CaptureRefusal("ambiguous-focus")
    }
  }

  const { window } = focused
  for (let entry = focused; entry !== window; entry = entry.parent) {
    if (entry.node.get_parent() !== entry.parent.node) {
      throw new CaptureRefusal("selection-changed")
    }
  }

  window.node.clear_cache_single()
  const windowStates = window.node.get_state_set()
  if (
    window.node.get_process_id() !== pid ||
    windowStates.contains(Atspi.StateType.DEFUNCT) ||
    !windowStates.contains(Atspi.StateType.ACTIVE) ||
    !isWindowRole(window.node.get_role()) ||
    window.node.get_name() !== title
  ) {
    throw new CaptureRefusal("selection-changed")
  }

  focused.node.clear_cache_single()
  const textStates = focused.node.get_state_set()
  if (
    focused.node.get_process_id() !== pid ||
    textStates.contains(Atspi.StateType.DEFUNCT) ||
    !textStates.contains(Atspi.StateType.FOCUSED) ||
    focused.node.get_role() === Atspi.Role.PASSWORD_TEXT
  ) {
    throw new CaptureRefusal("selection-changed")
  }
}

function readStableSelection(text) {
  if (!text) throw new CaptureRefusal("selection-unavailable")

  const ranges = readSelectionRanges(text)
  const { chunks, truncated } = readBoundedSelection(text, ranges)

  requireUnchangedRanges(text, ranges)
  for (const chunk of chunks) {
    const current = Text.get_text.call(text, chunk.start, chunk.end)
    if (typeof current !== "string" || current.slice(0, chunk.text.length) !== chunk.text) {
      throw new CaptureRefusal("selection-changed")
    }
  }
  requireUnchangedRanges(text, ranges)

  const selectedText = chunks.map((chunk) => chunk.text).join("\n")
  if (!selectedText.trim()) throw new CaptureRefusal("selection-unavailable")

  return { text: selectedText, truncated }
}

function readBoundedSelection(text, ranges) {
  const chunks = []
  let remaining = MAX_SELECTION_LENGTH

  for (const range of ranges) {
    if (remaining <= 0) return { chunks, truncated: true }

    const end = Math.min(range.end, range.start + remaining)
    const selectedText = Text.get_text.call(text, range.start, end)
    if (typeof selectedText !== "string") throw new CaptureRefusal("selection-unavailable")

    let boundedText = selectedText
    if (selectedText.length > remaining) {
      // AT-SPI offsets count code points; the handoff limit counts UTF-16 units.
      let cutoff = remaining
      const lastCodeUnit = selectedText.charCodeAt(cutoff - 1)
      if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) cutoff -= 1
      if (cutoff === 0) return { chunks, truncated: true }

      boundedText = selectedText.slice(0, cutoff)
    }

    chunks.push({ start: range.start, end, text: boundedText })
    remaining -= boundedText.length + 1
    if (end < range.end || boundedText.length < selectedText.length) {
      return { chunks, truncated: true }
    }
  }

  return { chunks, truncated: false }
}

function readSelectionRanges(text) {
  const count = Text.get_n_selections.call(text)
  if (count < 1 || count > MAX_RANGES) throw new CaptureRefusal("selection-unavailable")

  const ranges = []
  for (let index = 0; index < count; index++) {
    const range = Text.get_selection.call(text, index)
    if (!range || range.start_offset < 0 || range.end_offset <= range.start_offset) {
      throw new CaptureRefusal("selection-unavailable")
    }

    ranges.push({ start: range.start_offset, end: range.end_offset })
  }

  return ranges
}

function requireUnchangedRanges(text, ranges) {
  if (Text.get_n_selections.call(text) !== ranges.length) {
    throw new CaptureRefusal("selection-changed")
  }

  for (let index = 0; index < ranges.length; index++) {
    const current = Text.get_selection.call(text, index)
    const { start, end } = ranges[index]
    if (!current || current.start_offset !== start || current.end_offset !== end) {
      throw new CaptureRefusal("selection-changed")
    }
  }
}
