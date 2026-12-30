import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import vm from "node:vm"

const firefoxDirectory = new URL("../../firefox/", import.meta.url)
const contextSource = await fs.readFile(new URL("context.js", firefoxDirectory), "utf8")
const contentSource = await fs.readFile(new URL("content.js", firefoxDirectory), "utf8")
const manifest = JSON.parse(await fs.readFile(new URL("manifest.json", firefoxDirectory), "utf8"))
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

function legacyDiffDocument(pageUrl, rows) {
  return {
    location: { href: pageUrl },
    querySelectorAll(selector) {
      return selector.includes(".blob-code.js-file-line") ? rows : []
    },
  }
}

const context = { URL }
vm.runInNewContext(contextSource, context)
const {
  createEnvelope,
  extractGithubDiffLocation,
  formatPrompt,
  isEligiblePageUrl,
  isSupportedGithubUrl,
  normalizeSelectionText,
} = context.ompSendContext

for (const example of [
  { pageUrl: "https://github.com/org/repo/pull/42/files", supported: true },
  { pageUrl: "https://github.com/org/repo/issues/42", supported: false },
  { pageUrl: "https://evil.example/github.com/org/repo/pull/42", supported: false },
]) {
  test(`when checking ${example.pageUrl}, Firefox reports GitHub pull request support as ${example.supported}`, () => {
    // Arrange
    const { pageUrl, supported } = example

    // Act
    const isPullRequest = isSupportedGithubUrl(pageUrl)

    // Assert
    assert.equal(isPullRequest, supported)
  })
}

test("when blank lines alternate with nonblank selection lines, Firefox collapses those blank lines", () => {
  // Arrange
  const selection = "one\n\n two\n\nthree"

  // Act
  const normalized = normalizeSelectionText(selection)

  // Assert
  assert.equal(normalized, "one\n two\nthree")
})

test("when a selection contains an isolated blank line, Firefox preserves it", () => {
  // Arrange
  const selection = "one\n\ntwo\nthree"

  // Act
  const normalized = normalizeSelectionText(selection)

  // Assert
  assert.equal(normalized, "one\n\ntwo\nthree")
})

test("when Firefox loads the extension manifest, host access is limited to HTTP and HTTPS", () => {
  // Arrange
  const { permissions } = manifest

  // Act
  const hostPermissions = permissions.filter(
    (permission) => permission.includes("://") || permission === "<all_urls>"
  )

  // Assert
  assert.deepEqual(hostPermissions.sort(), ["http://*/*", "https://*/*"])
  assert.equal(permissions.includes("activeTab"), false)
  assert.equal(permissions.includes("storage"), false)
})

test("when Firefox loads the extension manifest, it schedules capture scripts on HTTP and HTTPS pages", () => {
  // Arrange
  const expectedScripts = [
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["context.js", "content.js"],
      run_at: "document_idle",
    },
  ]

  // Act
  const scripts = manifest.content_scripts

  // Assert
  assert.deepEqual(scripts, expectedScripts)
})

for (const example of [
  { pageUrl: "https://example.com/article", eligible: true },
  { pageUrl: "http://localhost:3000/", eligible: true },
  { pageUrl: "https://addons.mozilla.org/en-CA/firefox/addon/omp-send-context/", eligible: false },
  { pageUrl: "https://subdomain.addons.mozilla.org/", eligible: false },
  { pageUrl: "https://support.mozilla.org/en-US/", eligible: false },
  { pageUrl: "about:blank", eligible: false },
  { pageUrl: "file:///tmp/example.html", eligible: false },
]) {
  test(`when checking ${example.pageUrl}, Firefox reports capture eligibility as ${example.eligible}`, () => {
    // Arrange
    const { pageUrl, eligible } = example

    // Act
    const allowsCapture = isEligiblePageUrl(pageUrl)

    // Assert
    assert.equal(allowsCapture, eligible)
  })
}

test("when Firefox reads the manifest compatibility metadata, it declares no Android minimum version", () => {
  // Arrange
  const { browser_specific_settings: settings } = manifest

  // Act
  const geckoCompatibility = settings.gecko

  // Assert
  assert.equal(geckoCompatibility.strict_min_version_android, undefined)
})

test("when Firefox reads the manifest icons, the toolbar and extension use the same branded icons", () => {
  // Arrange
  const expectedIcons = {
    48: "icons/icon-48.png",
    96: "icons/icon-96.png",
    128: "icons/icon-128.png",
  }

  // Act
  const toolbarIcons = manifest.browser_action.default_icon

  // Assert
  assert.deepEqual(manifest.icons, expectedIcons)
  assert.deepEqual(toolbarIcons, expectedIcons)
})

test("when Firefox reads the toolbar action, the manifest points it at the extension popup", () => {
  // Arrange
  const toolbarAction = manifest.browser_action

  // Act
  const popup = toolbarAction.default_popup

  // Assert
  assert.equal(popup, "popup.html")
})

for (const iconSize of ["48", "96", "128"]) {
  test(`when Firefox reads the ${iconSize}px debug icon, the file has a PNG signature`, async () => {
    // Arrange
    const iconPath = new URL(`icons/icon-debug-${iconSize}.png`, firefoxDirectory)

    // Act
    const bytes = await fs.readFile(iconPath)

    // Assert
    assert.deepEqual([...bytes.subarray(0, 8)], pngSignature)
  })

  test(`when Firefox reads the declared ${iconSize}px extension icon, the file has a PNG signature`, async () => {
    // Arrange
    const iconPath = new URL(manifest.icons[iconSize], firefoxDirectory)

    // Act
    const bytes = await fs.readFile(iconPath)

    // Assert
    assert.deepEqual([...bytes.subarray(0, 8)], pngSignature)
  })
}

test("when Firefox reads the extension version, it matches the package version", async () => {
  // Arrange
  const packagePath = new URL("package.json", firefoxDirectory)

  // Act
  const firefoxPackage = JSON.parse(await fs.readFile(packagePath, "utf8"))

  // Assert
  assert.equal(firefoxPackage.version, manifest.version)
})

test("when contiguous added GitHub lines are selected, Firefox includes their file, side, and range in the handoff", () => {
  // Arrange
  const makeRow = (line, side) => {
    const code = {
      classList: {
        contains: (name) => name === "blob-code-" + (side === "after" ? "addition" : "deletion"),
      },
      closest: (selector) =>
        selector === "[data-tagsearch-path]" ? { getAttribute: () => "src/example.ts" } : tr,
      selected: true,
    }
    const tr = {
      querySelector: (selector) => ({
        getAttribute: (name) =>
          name === "data-line-number" && selector.includes("addition") ? String(line) : undefined,
      }),
    }
    return code
  }
  const rows = [makeRow(124, "after"), makeRow(125, "after")]
  const pageUrl = "https://github.com/org/repo/pull/42/files"
  const document = legacyDiffDocument(pageUrl, rows)
  const selection = {
    rangeCount: 1,
    getRangeAt: () => ({ intersectsNode: (node) => node.selected }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)
  const { prompt } = createEnvelope({
    selectionText: "const value = 1",
    pageUrl,
    diffLocation: location,
  })

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/example.ts",
    version: "modified",
    change: "added",
    lines: "124-125",
  })
  assert.match(
    prompt,
    /- File: src\/example\.ts\n\n- Version: modified\n\n- Change: added\n\n- Lines: 124-125 in the modified file/
  )
})

test("when the same GitHub line number is selected on either side, Firefox builds distinct original and modified permalinks", () => {
  // Arrange
  const pageUrl = "https://github.com/icefoganalytics/wrap/pull/490/changes"
  const makeDocument = (side, line) => {
    const cell = {
      getAttribute: (name) =>
        name === "data-line-number"
          ? String(line)
          : `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1${side === "after" ? "R" : "L"}${line}`,
    }
    const code = {
      classList: {
        contains: (name) => name === `blob-code-${side === "after" ? "addition" : "deletion"}`,
      },
      closest: (selector) =>
        selector === "[data-tagsearch-path]"
          ? { getAttribute: () => "web/src/components/dashboards/DashboardTitleRow.vue" }
          : {
              querySelector: (query) =>
                query.includes(side === "after" ? "addition" : "deletion") ? cell : undefined,
            },
    }
    return legacyDiffDocument(pageUrl, [code])
  }
  const afterDocument = makeDocument("after", 8)
  const beforeDocument = makeDocument("before", 8)
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const after = extractGithubDiffLocation(afterDocument, selection)
  const before = extractGithubDiffLocation(beforeDocument, selection)
  const { prompt } = createEnvelope({
    selectionText: "selected after code",
    pageUrl,
    diffLocation: after,
  })

  // Assert
  assert.equal(
    after.permalink,
    "https://github.com/icefoganalytics/wrap/pull/490/changes#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R8"
  )
  assert.equal(
    before.permalink,
    "https://github.com/icefoganalytics/wrap/pull/490/changes#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1L8"
  )
  assert.match(
    prompt,
    /- Location: https:\/\/github\.com\/icefoganalytics\/wrap\/pull\/490\/changes#diff-.*R8/
  )
})

test("when contiguous GitHub lines are selected on the modified side, Firefox links to their full range", () => {
  // Arrange
  const lines = [8, 9]
  const rows = lines.map((line) => {
    const cell = {
      getAttribute: (name) =>
        name === "data-line-number"
          ? String(line)
          : `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R${line}`,
    }
    return {
      classList: { contains: (name) => name === "blob-code-addition" },
      closest: (selector) =>
        selector === "[data-tagsearch-path]"
          ? { getAttribute: () => "src/example.ts" }
          : { querySelector: (query) => (query.includes("addition") ? cell : undefined) },
    }
  })
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files" },
    querySelectorAll: () => rows,
  }
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.equal(
    location.permalink,
    "https://github.com/org/repo/pull/42/files#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R8-R9"
  )
})

test("when GitHub exposes line anchors and a PR head SHA, Firefox renders the modified range and head commit", () => {
  // Arrange
  const rows = [8, 9].map((line) => ({
    classList: { contains: () => false },
    getAttribute: (name) =>
      ({
        "data-diff-side": "right",
        "data-line-number": String(line),
        "data-line-anchor": `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R${line}`,
      })[name],
    closest: (selector) =>
      selector === "table"
        ? {
            getAttribute: (name) =>
              name === "aria-label"
                ? "Diff for: web/src/components/dashboards/DashboardTitleRow.vue"
                : undefined,
          }
        : undefined,
    querySelector: () => undefined,
  }))
  const document = {
    location: { href: "https://github.com/icefoganalytics/wrap/pull/490/changes" },
    querySelectorAll(selector) {
      if (selector.includes("data-head-sha")) {
        return [
          {
            getAttribute(name) {
              if (name === "data-head-sha") return "0123456789abcdef0123456789abcdef01234567"
              if (name === "data-commit") return "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
              return undefined
            },
          },
        ]
      }
      if (selector.includes("[data-line-anchor][data-line-number]")) return rows
      return []
    },
  }
  const selection = {
    rangeCount: 1,
    getRangeAt: () => ({ intersectsNode: () => true }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)
  const prompt = formatPrompt({
    selectionText: "selected code",
    url: location.permalink,
    title: "WRAPX-270",
    diffLocation: location,
  })

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "web/src/components/dashboards/DashboardTitleRow.vue",
    version: "modified",
    change: "context",
    lines: "8-9",
    permalink:
      "https://github.com/icefoganalytics/wrap/pull/490/changes#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R8-R9",
    headCommit: "0123456789abcdef0123456789abcdef01234567",
  })
  assert.match(
    prompt,
    /- File: web\/src\/components\/dashboards\/DashboardTitleRow\.vue\n\n- Version: modified\n\n- Change: context\n\n- Lines: 8-9 in the modified file\n\n- Head commit: 0123456789abcdef0123456789abcdef01234567/
  )
})

const pullPath = "/owner/project/pull/42"
const olderCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const headCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
const comparisonMenu = `${pullPath}/show_toc?sha1=${olderCommit}&sha2=${headCommit}`

for (const [scenario, view, menu, expected] of [
  ["a full PR diff lists older commits first", "files", comparisonMenu, headCommit],
  ["an individual commit is open", `commits/${olderCommit}`, comparisonMenu, undefined],
  ["the diff URL selects a comparison", `files?sha2=${olderCommit}`, comparisonMenu, undefined],
  ["only the commit picker is present", "files", undefined, undefined],
  [
    "the comparison belongs to another PR",
    "files",
    comparisonMenu.replace("/42/", "/41/"),
    undefined,
  ],
  ["the comparison end is not a full SHA", "files", `${pullPath}/show_toc?sha2=bad`, undefined],
]) {
  test(`when ${scenario}, the handoff ${expected ? "includes the PR head" : "omits the head but keeps the selection"}`, () => {
    // Arrange
    const anchor = "diff-exampleR8"
    const pageUrl = `https://github.com${pullPath}/${view}`
    const row = {
      getAttribute: (name) =>
        ({ "data-line-number": "8", "data-line-anchor": anchor, "data-diff-side": "right" })[name],
      closest: (selector) =>
        selector === "table" ? { getAttribute: () => "Diff for: example.js" } : null,
    }
    const commits = [olderCommit, headCommit].map((sha) => ({ getAttribute: () => sha }))
    const document = {
      location: { href: pageUrl },
      querySelector: (selector) =>
        selector.includes("show_toc") && menu ? { getAttribute: () => menu } : null,
      querySelectorAll(selector) {
        if (selector.includes("data-head-sha")) return []
        if (selector.includes("data-commit")) return commits
        return [row]
      },
    }
    const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

    // Act
    const diffLocation = extractGithubDiffLocation(document, selection)
    const { prompt } = createEnvelope({ selectionText: "selected code", pageUrl, diffLocation })

    // Assert
    assert.deepEqual(
      prompt.match(/^- Head commit: .+$/gm) ?? [],
      expected ? [`- Head commit: ${expected}`] : []
    )
    assert.ok(prompt.includes(`${pageUrl}#${anchor}`))
    assert.ok(prompt.includes("```\nselected code\n```"))
  })
}

test("when both selection endpoints are on the original side, Firefox reports only the original lines", () => {
  // Arrange
  const rows = [8, 9, 10, 11, 12, 13, 14, 15, 16]
    .map((line) => ["left", line])
    .concat([8, 9, 10, 11, 12, 13, 14, 15].map((line) => ["right", line]))
    .map(([side, line]) => ({
      classList: { contains: () => false },
      getAttribute: (name) =>
        ({
          "data-diff-side": side,
          "data-line-number": String(line),
          "data-line-anchor": `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1${side === "left" ? "L" : "R"}${line}`,
        })[name],
      closest: (selector) =>
        selector === "table"
          ? {
              getAttribute: (name) =>
                name === "aria-label"
                  ? "Diff for: web/src/components/dashboards/DashboardTitleRow.vue"
                  : undefined,
            }
          : undefined,
      querySelector: () => undefined,
    }))
  const leftCell = { getAttribute: () => "left" }
  const document = {
    location: { href: "https://github.com/icefoganalytics/wrap/pull/490/changes" },
    querySelectorAll: (selector) =>
      selector.includes("data-head-sha") || selector.includes("data-commit") ? [] : rows,
  }
  const selection = {
    rangeCount: 1,
    anchorNode: { parentElement: { closest: () => leftCell } },
    focusNode: { parentElement: { closest: () => leftCell } },
    getRangeAt: () => ({ intersectsNode: () => true }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)
  const prompt = formatPrompt({
    selectionText: "original code",
    url: location.permalink,
    title: "WRAPX-270",
    diffLocation: location,
  })

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "web/src/components/dashboards/DashboardTitleRow.vue",
    version: "original",
    change: "context",
    lines: "8-16",
    permalink:
      "https://github.com/icefoganalytics/wrap/pull/490/changes#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1L8-L16",
  })
  assert.match(
    prompt,
    /- Version: original\n\n- Change: context\n\n- Lines: 8-16 in the original file/
  )
})

test("when selected split diff rows carry left-side cell anchors, Firefox links to the original range", () => {
  // Arrange
  const rows = [8, 9, 10, 11, 12, 13, 14, 15, 16]
    .map((line) => ["left", line])
    .concat([8, 9, 10, 11, 12, 13, 14, 15].map((line) => ["right", line]))
    .map(([side, line]) => {
      const leftCell = {
        getAttribute: (name) =>
          name === "data-line-number"
            ? String(line)
            : `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1L${line}`,
      }
      const rightCell = {
        getAttribute: (name) =>
          name === "data-line-number"
            ? String(line)
            : `diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1R${line}`,
      }
      const row = {
        getAttribute: (name) => (name === "data-split-side" ? side : undefined),
        classList: { contains: () => false },
        closest: (selector) =>
          selector === "tr"
            ? {
                querySelector: (query) =>
                  query.includes(":not")
                    ? leftCell
                    : query.includes("js-blob-rnum")
                      ? rightCell
                      : undefined,
              }
            : selector === "[data-tagsearch-path]"
              ? { getAttribute: () => "web/src/components/dashboards/DashboardTitleRow.vue" }
              : undefined,
        querySelector: () => undefined,
      }
      return row
    })
  const document = {
    location: { href: "https://github.com/icefoganalytics/wrap/pull/490/changes" },
    querySelectorAll: (selector) =>
      selector.includes("data-head-sha") || selector.includes("data-commit") ? [] : rows,
  }
  const leftCell = { getAttribute: () => "left" }
  const selection = {
    rangeCount: 1,
    anchorNode: { parentElement: { closest: () => leftCell } },
    focusNode: { parentElement: { closest: () => leftCell } },
    getRangeAt: () => ({ intersectsNode: () => true }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "web/src/components/dashboards/DashboardTitleRow.vue",
    version: "original",
    change: "context",
    lines: "8-16",
    permalink:
      "https://github.com/icefoganalytics/wrap/pull/490/changes#diff-c4ff09aa6de01afd7b040b9c957c2c1de47a029f70e3bade00120be8caa8daf1L8-L16",
  })
})

test("when the deleted half of a split row is selected, Firefox reports a removal on the original side", () => {
  // Arrange
  const makeRow = (side, change) => {
    const leftCell = { getAttribute: (name) => (name === "data-line-number" ? "8" : "diff-fileL8") }
    const rightCell = {
      getAttribute: (name) => (name === "data-line-number" ? "8" : "diff-fileR8"),
    }
    return {
      getAttribute: (name) => (name === "data-split-side" ? side : undefined),
      classList: { contains: (name) => name === `blob-code-${change}` },
      closest: (selector) =>
        selector === "tr"
          ? { querySelector: (query) => (query.includes(":not") ? leftCell : rightCell) }
          : selector === "[data-tagsearch-path]"
            ? { getAttribute: () => "src/example.ts" }
            : undefined,
      querySelector: (selector) =>
        selector === ".deletion" || selector === ".addition" ? {} : undefined,
    }
  }
  const rows = [makeRow("left", "deletion"), makeRow("right", "addition")]
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files?diff=split" },
    querySelectorAll: (selector) =>
      selector.includes("data-head-sha") || selector.includes("data-commit") ? [] : rows,
  }
  const leftCell = { getAttribute: () => "left" }
  const selection = {
    rangeCount: 1,
    anchorNode: { parentElement: { closest: () => leftCell } },
    focusNode: { parentElement: { closest: () => leftCell } },
    getRangeAt: () => ({ intersectsNode: () => true }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/example.ts",
    version: "original",
    change: "removed",
    lines: "8",
    permalink: "https://github.com/org/repo/pull/42/files?diff=split#diff-fileL8",
  })
})

test("when the selection crosses from a deletion to an addition, Firefox reports both sides as a mixed change", () => {
  // Arrange
  const makeRow = (side, change) => ({
    classList: { contains: () => false },
    getAttribute: (name) =>
      ({
        "data-diff-side": side,
        "data-line-number": "8",
        "data-line-anchor": `diff-c4ff09aa8daf1${side === "left" ? "L" : "R"}8`,
      })[name],
    closest: (selector) =>
      selector === "table"
        ? {
            getAttribute: (name) =>
              name === "aria-label" ? "Diff for: src/example.ts" : undefined,
          }
        : undefined,
    querySelector: (selector) => (selector === `.${change}` ? {} : undefined),
  })
  const rows = [makeRow("left", "deletion"), makeRow("right", "addition")]
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files" },
    querySelectorAll: (selector) =>
      selector.includes("data-head-sha") || selector.includes("data-commit") ? [] : rows,
  }
  const leftCell = { getAttribute: () => "left" }
  const rightCell = { getAttribute: () => "right" }
  const selection = {
    rangeCount: 1,
    anchorNode: { parentElement: { closest: () => leftCell } },
    focusNode: { parentElement: { closest: () => rightCell } },
    getRangeAt: () => ({ intersectsNode: () => true }),
  }

  // Act
  const location = extractGithubDiffLocation(document, selection)
  const prompt = formatPrompt({
    selectionText: "old and new code",
    url: document.location.href,
    diffLocation: location,
  })

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/example.ts",
    version: "original and modified",
    change: "mixed",
    lines: "original 8; modified 8",
  })
  assert.match(
    prompt,
    /- Version: original and modified\n\n- Change: mixed\n\n- Lines: original file 8; modified file 8/
  )
})

test("when a deleted GitHub diff line is selected, Firefox reports its original line number", () => {
  // Arrange
  const code = {
    classList: { contains: (name) => name === "blob-code-deletion" },
    getAttribute: () => null,
    closest: (selector) =>
      selector === "[data-tagsearch-path]"
        ? { getAttribute: () => "src/removed.ts" }
        : {
            querySelector: (query) => ({
              getAttribute: (name) =>
                name === "data-line-number" && query.includes("deletion") ? "42" : undefined,
            }),
          },
  }
  const document = legacyDiffDocument("https://github.com/org/repo/pull/42/files", [code])
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/removed.ts",
    version: "original",
    change: "removed",
    lines: "42",
  })
})

test("when a legacy diff has a nested deletion marker but no split side, Firefox still identifies the original line as removed", () => {
  // Arrange
  const cell = { getAttribute: (name) => (name === "data-line-number" ? "42" : undefined) }
  const code = {
    classList: { contains: () => false },
    getAttribute: () => null,
    closest: (selector) =>
      selector === "[data-tagsearch-path]"
        ? { getAttribute: () => "src/removed.ts" }
        : { querySelector: (query) => (query.includes("deletion") ? cell : undefined) },
    querySelector: (selector) => (selector === ".deletion" ? {} : undefined),
  }
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files" },
    querySelectorAll: (selector) =>
      selector.includes("data-head-sha") || selector.includes("data-commit") ? [] : [code],
  }
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/removed.ts",
    version: "original",
    change: "removed",
    lines: "42",
  })
})

test("when selected GitHub lines are not contiguous, Firefox keeps the file and change but omits the line range", () => {
  // Arrange
  const makeRow = (line) => ({
    classList: { contains: (name) => name === "blob-code-addition" },
    closest: (selector) =>
      selector === "[data-tagsearch-path]"
        ? { getAttribute: () => "src/example.ts" }
        : {
            querySelector: (query) => ({
              getAttribute: (name) =>
                name === "data-line-number" && query.includes("addition")
                  ? String(line)
                  : undefined,
            }),
          },
  })
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files" },
    querySelectorAll: () => [makeRow(124), makeRow(126)],
  }
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(location)), {
    file: "src/example.ts",
    version: "modified",
    change: "added",
  })
})

test("when a GitHub selection spans two files, Firefox omits ambiguous diff location metadata", () => {
  // Arrange
  const document = {
    location: { href: "https://github.com/org/repo/pull/42/files" },
    querySelectorAll: () => [
      {
        classList: { contains: () => false },
        closest: (selector) =>
          selector === "[data-tagsearch-path]"
            ? { getAttribute: () => "a.ts" }
            : { querySelector: () => ({ getAttribute: () => "1" }) },
      },
      {
        classList: { contains: () => false },
        closest: (selector) =>
          selector === "[data-tagsearch-path]"
            ? { getAttribute: () => "b.ts" }
            : { querySelector: () => ({ getAttribute: () => "2" }) },
      },
    ],
  }
  const selection = { rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => true }) }

  // Act
  const location = extractGithubDiffLocation(document, selection)

  // Assert
  assert.equal(location, undefined)
})

test("when the content script receives a GitHub capture request, it returns the page URL, selected text, and diff metadata", async () => {
  // Arrange
  let listener
  const selection = {
    anchorNode: null,
    toString: () => "const value = 1",
  }
  vm.runInNewContext(contentSource, {
    browser: {
      runtime: {
        onMessage: {
          addListener: (callback) => {
            listener = callback
          },
        },
        sendMessage: async () => undefined,
      },
    },
    window: {
      getSelection: () => selection,
      location: { href: "https://github.com/org/repo/pull/42/files" },
    },
    ompSendContext: {
      extractGithubDiffLocation: () => ({
        file: "src/example.ts",
        version: "modified",
        change: "added",
        lines: "124",
      }),
      normalizeSelectionText: (text) => text,
    },
    document: { title: "Test pull request" },
  })

  // Act
  const capture = await listener({ type: "capture-context" })

  // Assert
  assert.equal(capture.pageUrl, "https://github.com/org/repo/pull/42/files")
  assert.equal(capture.selectionText, "const value = 1")
  assert.deepEqual(capture.diffLocation, {
    file: "src/example.ts",
    version: "modified",
    change: "added",
    lines: "124",
  })
})

test("when a GitHub diff permalink is supplied, Firefox uses it in the protocol v1 handoff", () => {
  // Arrange
  const capture = {
    selectionText: "return db.transaction(async () => {})",
    linkUrl: "https://github.com/org/repo/pull/42/files#diff-abcR53",
    pageUrl: "https://github.com/org/repo/pull/42/files",
    title: "Add transactions",
  }

  // Act
  const envelope = createEnvelope(capture)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(envelope)), {
    version: 1,
    source: "firefox",
    prompt:
      "# OMP Agent Handoff\n\n## GitHub\n\n- Title: Add transactions\n\n- Location: https://github.com/org/repo/pull/42/files#diff-abcR53\n\n## Selected text\n\n```\nreturn db.transaction(async () => {})\n```\n\n",
    metadata: {
      url: "https://github.com/org/repo/pull/42/files#diff-abcR53",
      title: "Add transactions",
    },
  })
})

test("when a generic web selection includes another link, Firefox uses the selected page in the protocol v1 handoff", () => {
  // Arrange
  const capture = {
    selectionText: "const value = 1",
    linkUrl: "https://example.com/other",
    pageUrl: "https://example.com/article",
    title: "An article",
  }

  // Act
  const envelope = createEnvelope(capture)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(envelope)), {
    version: 1,
    source: "firefox",
    prompt:
      "# OMP Agent Handoff\n\n## Web page\n\n- Title: An article\n\n- Location: https://example.com/article\n\n## Selected text\n\n```\nconst value = 1\n```\n\n",
    metadata: {
      url: "https://example.com/article",
      title: "An article",
    },
  })
})

test("when the selection contains a triple-backtick code fence, Firefox wraps it in a longer fence", () => {
  // Arrange
  const selection = "```js\nconst value = 1\n```"
  const url = "https://github.com/org/repo/pull/42"

  // Act
  const prompt = formatPrompt({ selectionText: selection, url })

  // Assert
  assert.equal(
    prompt,
    "# OMP Agent Handoff\n\n## GitHub\n\n- Location: https://github.com/org/repo/pull/42\n\n## Selected text\n\n````\n```js\nconst value = 1\n```\n````\n\n"
  )
})

test("when follow-up text is appended to the Firefox prompt, it stays outside the selection fence", () => {
  // Arrange
  const selectionText = "selected text"
  const url = "https://example.com/article"
  const followUp = "that seemed to work?"

  // Act
  const prompt = formatPrompt({ selectionText, url, github: false })
  const promptWithFollowUp = `${prompt}${followUp}`

  // Assert
  assert.equal(prompt.endsWith("```\n\n"), true)
  assert.equal(promptWithFollowUp.includes("```\n\nthat seemed to work?"), true)
})

test("when the selected GitHub link is not a valid URL, Firefox falls back to the page URL", () => {
  // Arrange
  const capture = {
    selectionText: "const value = 1",
    linkUrl: "not-a-url",
    pageUrl: "https://github.com/org/repo/pull/42",
  }

  // Act
  const envelope = createEnvelope(capture)

  // Assert
  assert.equal(envelope.metadata.url, "https://github.com/org/repo/pull/42")
})

test("when there is no selected text on a GitHub pull request, Firefox rejects the handoff", () => {
  // Arrange
  const capture = {
    selectionText: "",
    pageUrl: "https://github.com/org/repo/pull/42",
  }

  // Act / Assert
  assert.throws(() => createEnvelope(capture), /Select GitHub code/)
})

test("when selected text comes from an unsupported page, Firefox rejects the handoff", () => {
  // Arrange
  const capture = {
    selectionText: "const value = 1",
    pageUrl: "about:blank",
  }

  // Act / Assert
  assert.throws(() => createEnvelope(capture), /does not support this page/)
})
