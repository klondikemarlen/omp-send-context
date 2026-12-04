import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const probePath = fileURLToPath(new URL("./fixtures/terminal-focus-lifecycle.mjs", import.meta.url))
const linuxOnly = { skip: process.platform !== "linux" }

test(
  "when OMP redirects stdout, focus mode stays on the PTY until process exit",
  linuxOnly,
  (t) => {
    // Arrange
    const probe = prepareProbe(t)

    // Act
    const { terminal, output } = runProbe(probe, 'exec "$TEST_NODE" "$TEST_PROBE" > "$TEST_STDOUT"')

    // Assert
    assert.equal(terminal, "\x1b[?1004h<started>\x1b[?1004h<switched><shutdown>\x1b[?1004l")
    assert.ok(output.terminalSettingsBefore)
    assert.equal(output.terminalSettingsAfter, output.terminalSettingsBefore)
  }
)

test(
  "when stdin is redirected, focus reporting leaves the enclosing PTY and input untouched",
  linuxOnly,
  (t) => {
    // Arrange
    const probe = prepareProbe(t)
    const input = "one line\nsecond line\n"
    writeFileSync(probe.TEST_STDIN, input)

    // Act
    const { terminal, output } = runProbe(
      probe,
      'exec "$TEST_NODE" "$TEST_PROBE" < "$TEST_STDIN" > "$TEST_STDOUT"'
    )

    // Assert
    assert.equal(terminal, "<started><switched><shutdown>")
    assert.equal(output.input, input)
  }
)

test(
  "when a process inherits TTY stdin but has no controlling terminal, its PTY gets no focus controls",
  linuxOnly,
  (t) => {
    // Arrange
    const probe = prepareProbe(t)

    // Act
    const { terminal, output } = runProbe(
      probe,
      'exec setsid --wait "$TEST_NODE" "$TEST_PROBE" > "$TEST_STDOUT"'
    )

    // Assert
    assert.equal(terminal, "<started><switched><shutdown>")
    assert.ok(output.terminalSettingsBefore)
    assert.equal(output.terminalSettingsAfter, output.terminalSettingsBefore)
  }
)

function prepareProbe(t) {
  const home = mkdtempSync(join(tmpdir(), "omp-focus-mode-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return {
    HOME: home,
    XDG_RUNTIME_DIR: home,
    OMP_CONTEXT_BRIDGE_PORT: "0",
    TEST_NODE: process.execPath,
    TEST_PROBE: probePath,
    TEST_STDIN: join(home, "stdin"),
    TEST_STDOUT: join(home, "stdout"),
  }
}

function runProbe(probe, command) {
  const result = spawnSync("script", ["-q", "-e", "-c", command, "/dev/null"], {
    env: { ...process.env, ...probe },
    encoding: "utf8",
    input: "",
    timeout: 4000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  return { terminal: result.stdout, output: JSON.parse(readFileSync(probe.TEST_STDOUT, "utf8")) }
}
