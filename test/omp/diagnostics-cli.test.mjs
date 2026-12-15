import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const run = promisify(execFile)
const cli = fileURLToPath(import.meta.resolve("#root/bin/omp-send-context"))

async function createIsolatedCli(t, { diagnostics }) {
  const directory = await mkdtemp(join(tmpdir(), "omp-send-context-cli-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const lockFile = join(directory, "settings.json")
  await writeFile(
    lockFile,
    JSON.stringify({
      settings: {
        "omp-send-context": { diagnostics },
      },
    })
  )

  const bin = join(directory, "bin")
  await mkdir(bin)
  const fixture = import.meta.resolve("./fixtures/diagnostics-plugin-config.mjs")
  await writeFile(
    join(bin, "omp"),
    `#!/usr/bin/env node
import { execPluginConfig } from ${JSON.stringify(fixture)}
const result = await execPluginConfig("omp", process.argv.slice(2), {
  lockFile: ${JSON.stringify(lockFile)},
  cwd: process.cwd(),
})
process.stdout.write(result.stdout)
`,
    { mode: 0o700 }
  )

  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
  function runDiagnostics(action) {
    return run(process.execPath, [cli, "diagnostics", action], { cwd: directory, env })
  }

  async function savedPreference() {
    const profile = JSON.parse(await readFile(lockFile, "utf8"))
    return profile.settings["omp-send-context"].diagnostics
  }

  return { diagnostics: runDiagnostics, savedPreference }
}

test(
  "when diagnostics on saves the native profile setting, a separate status command reads on",
  { skip: process.platform === "win32" },
  async (t) => {
    // Arrange
    const { diagnostics, savedPreference } = await createIsolatedCli(t, { diagnostics: false })

    // Act
    await diagnostics("on")

    // Assert
    assert.equal(await savedPreference(), true)
    const { stdout } = await diagnostics("status")
    assert.match(stdout, /Routing diagnostics are on in this directory/)
  }
)

test(
  "when the shell action is invalid, the CLI rejects it without changing diagnostics",
  { skip: process.platform === "win32" },
  async (t) => {
    // Arrange
    const { diagnostics, savedPreference } = await createIsolatedCli(t, { diagnostics: true })

    // Act
    const invalid = diagnostics("of")

    // Assert
    await assert.rejects(invalid, { code: 2, stderr: /^Usage: omp-send-context diagnostics/ })
    assert.equal(await savedPreference(), true)
    const { stdout } = await diagnostics("status")
    assert.match(stdout, /Routing diagnostics are on in this directory/)
  }
)
