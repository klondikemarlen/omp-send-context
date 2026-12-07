# Publishing the Firefox Client

This guide covers publishing `firefox/` as a signed Firefox add-on through Mozilla Add-ons (AMO). The AMO add-on, VS Code/OMP package, and Firefox native-host Debian package are separate artifacts and follow their own release paths.

Official references:

- [AMO signing and distribution overview](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
- [Submitting an add-on](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/)
- [`web-ext` command reference](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/)
- [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

## Release boundary

- `firefox/manifest.json` and `firefox/package.json` carry the Firefox client version.
- `firefox/native-host/package.json` carries the Linux Firefox native messaging host version.
- `package.json` and `package-lock.json` carry the VS Code/OMP package version.
- `firefox/manifest.json` contains the stable extension ID `omp-send-context@klondikemarlen.github.io`.
- The Linux Firefox native messaging host manifest must allowlist that exact extension ID. Never change the ID casually; an ID change requires a coordinated host manifest update and a new AMO installation path.
- The Linux native messaging host is not uploaded to AMO. Ubuntu 26.04 (Resolute) `amd64` users can install it through the project's OBS APT archive; see the [Firefox setup guide](/docs/product/firefox.md#install-the-linux-native-messaging-host) for package and checkout installs.

## Refresh listing documentation without a new add-on

For a description or documentation-link change, update `docs/firefox-amo-metadata.json`, review and merge that change, then edit only the existing listing metadata. AMO's [metadata edit API](https://mozilla.github.io/addons-server/topics/api/addons.html#edit) supports an authenticated `PATCH /api/v5/addons/addon/omp-send-context/` with translated `summary`, `description`, and `developer_comments` fields.

Use the existing local credential setup; never print credentials or generated authorization tokens. Do not send the metadata file's `version` block, sign/upload an unchanged XPI, or publish the native-host package for a listing-only edit. After the update, read the public listing back, verify its documentation links and concise copy, and confirm the add-on version is unchanged.

Keep current user-facing instructions in the product guide and link to it from the listing. Historical version release notes remain historical.

## Before publishing

1. Create a GitHub issue and issue-named branch.
2. Implement the client and open a pull request against `main`.
3. Install dependencies and run the reproducible checks:

   ```bash
   npm ci
   npm test
   npm run test:firefox-native-host
   npx web-ext lint --source-dir firefox --ignore-files 'native-host/**' 'native-host/' 'scripts/**' 'scripts/'
   ```

4. Install and register the Linux native-messaging host before interactive QA. Follow the [Firefox setup guide](/docs/product/firefox.md#install-the-linux-native-messaging-host) for the OBS package, checkout install, and proxy registration for Snap or Flatpak Firefox. The sandboxed registration command must pass when testing sandboxed Firefox.
5. Start a fresh OMP process. Firefox may pick up the manifest and proxy registration live; reload the add-on or fully restart Firefox if needed. Run the [Firefox Manual QA](../qa-scenarios/firefox.md) flow in a fresh Firefox profile. Test cases 1–4 must be **PASS** with `native:succeeded`; test case 5 must be **PASS** with the expected clipboard fallback evidence.
6. Review the packaged source. Do not include credentials, local bridge state, test fixtures, or the native host in the Firefox add-on artifact.
7. Confirm the manifest's `browser_specific_settings.gecko.id`, minimum Firefox version, permissions, host scope, and `data_collection_permissions` are intentional.
8. Merge the implementation pull request only after review, automated checks, native-host registration, and interactive QA are complete.

## Publish the Native Host Through OBS

Publish only source package `omp-send-context-firefox-host` in OBS project `home:klondikemarlen:omp-send-context`, build repository `xUbuntu_26.04`, worker `x86_64`. Its APT client target is Ubuntu 26.04 (Resolute) `amd64`. Keep the old Launchpad archive available for existing installations; do not upload new releases to it.

For a native-host-only fix, leave the unchanged add-on and OMP/Marketplace versions alone. Update `firefox/native-host/package.json` and `firefox/native-host/debian/changelog` on the reviewed release branch after the implementation merge. Verify both the JavaScript source host and the compiled Go host, then run [multiple-session Firefox QA](/docs/qa-scenarios/firefox.md#7-multiple-omp-sessions) through Firefox's native-messaging API and inspect the actual destination prompt. The full capture/metadata/fallback cases remain required when the add-on changes.

Build the Debian native source from the reviewed release revision. For `previous_version`, use the latest published Debian version for the target client, including any epoch or revision. If verifying the original migration, use the last PPA version as the baseline. The [Debian package declaration](/firefox/native-host/debian/control) defines the package name and architecture; inspect the built `.deb` to verify the client architecture rather than inferring it from the worker.

### Prepare and Upload Debian Source

In a disposable environment with Git, tar, `dpkg-dev`, and `debhelper`, set `release_commit` to the full reviewed release commit. The [Debian changelog](/firefox/native-host/debian/changelog) defines the candidate version. From the repository root, export and build only that commit's native-host source:

```bash
(
  set -eu
  build_dir=$(mktemp -d)
  printf 'Build artifacts: %s\n' "$build_dir"
  git archive --format=tar --output="$build_dir/release.tar" "$release_commit" firefox/native-host
  tar -xf "$build_dir/release.tar" -C "$build_dir"
  cd "$build_dir/firefox/native-host"
  version=$(dpkg-parsechangelog -S Version)
  dpkg --compare-versions "$version" gt "$previous_version"
  dpkg-buildpackage -S -d -us -uc
  cd ..
  dpkg-source --require-strong-checksums -x "omp-send-context-firefox-host_${version#*:}.dsc" verified-source
)
```

`dpkg-source` checks the referenced files on extraction. Verify the SHA-256 sums in the resulting `.dsc` and record the release commit and source hashes. With the authorized OBS account, check out only the target package using `osc checkout home:klondikemarlen:omp-send-context omp-send-context-firefox-host`. In the OBS checkout, replace the prior release's source files and commit the new `.dsc` and **every source file it references**, with the reviewed release commit in the message. Do not upload the local `.deb`, `.changes`, or unrelated files. Verify OBS reports a successful build at the new source revision for `xUbuntu_26.04` / `x86_64`.

### Verify Archive Trust and the Installed Host

1. Use the tracked [`omp-send-context.sources`](../product/omp-send-context.sources), which embeds the verified key scoped to this archive. Use authenticated `osc signkey --notraverse home:klondikemarlen:omp-send-context` to obtain the project key independently of the download archive. Compare its full fingerprint with the archive's `Release.key`, the embedded key, and the fingerprint in the [Firefox setup guide](/docs/product/firefox.md#install-the-linux-native-messaging-host). Stop if any differ. Never add this key to global APT trust.
2. In disposable Resolute `amd64`, inspect the signed `InRelease` (or `Release` and `Release.gpg`) against only that key. Compare the signed SHA-256 digest with the applicable `Packages` index. In that index, find the `omp-send-context-firefox-host` entry with the release version and `amd64` architecture, then download the entry's `Filename` and check its SHA-256. Run `dpkg-deb -f "$deb" Package Version Architecture`; require all three fields to match the signed-index entry. Stop if any expected record is missing or any check disagrees.
3. Start with the previous published version in disposable Resolute `amd64`. For migration QA, install `1.7.5~ppa1` from the PPA and add OBS **alongside** it, as in [#206](https://github.com/klondikemarlen/omp-send-context/issues/206). Refresh with `apt-get update -o APT::Update::Error-Mode=any`, then inspect `apt-cache policy omp-send-context-firefox-host`. Proceed only if the expected release version is the candidate and the permanent OBS archive is its sole source. Upgrade through APT and verify the installed name, version, and architecture with `dpkg-query -W -f='${Package} ${Version} ${Architecture}\n' omp-send-context-firefox-host`. Remove and reinstall the exact release version; require APT to fetch it from OBS and repeat the installed identity check. Do not perform release QA on your normal workstation.
4. Use a clean desktop user with no checkout host manifest or launcher. Run `dpkg -S /usr/lib/mozilla/native-messaging-hosts/omp_send_context.json /usr/bin/omp-send-context-native-host` and require the installed package to own both paths. Read the installed manifest and check its `path` against that executable and its `allowed_extensions` against the ID in [`firefox/manifest.json`](/firefox/manifest.json). For the package layout, see the [Debian install rules](/firefox/native-host/debian/rules). Start fresh Firefox and OMP processes and use the [Firefox QA scenario](/docs/qa-scenarios/firefox.md#fresh-profile-setup) to send a known selection; require the receiving prompt to include the exact selection and the Firefox debug log to report `native:succeeded`. For sandboxed Firefox, follow the scenario's proxy prerequisites. Stop on an ownership or manifest mismatch, a missing delivery, or clipboard fallback; a direct executable probe cannot prove discovery by Firefox.
5. Before announcing a native-host release or publishing an AMO update that depends on it, record the reviewed commit, OBS source revision, signed-index and binary hashes, APT origin and installed version, and fresh Firefox delivery result. A locally compiled or extracted package does not prove installation or discovery.

When a release changes the desktop shortcut receiver, also verify package ownership of `/usr/bin/omp-send-context-desktop-host` and `/usr/lib/mozilla/native-messaging-hosts/omp_send_context_desktop.json`, the manifest’s executable path and extension allowlist, and registration of both manifests for a sandboxed Firefox install. Exercise the [GNOME–Firefox desktop handoff](../qa-scenarios/gnome-shell.md#firefox-handoff-in-the-same-desktop-session) with the matching companion candidate and the installed package before announcing the receiver change. Ordinary native delivery does not test this reverse control path. Confirmed-refusal feedback requires the updated companion and host 1.7.7 or later; verify the host release and installation before announcing that feedback to GNOME users. A host release does not submit or authorize a GNOME Extensions update.

For the first OBS release, see the [recorded archive, package and migration checks](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292554832) and the [recorded system Firefox delivery check](https://github.com/klondikemarlen/omp-send-context/issues/206#issuecomment-7292639366). The system Firefox check does not establish sandbox proxy coverage.

## Build the AMO upload artifact

From the release checkout:

```bash
npm ci
npm run package:firefox
```

The command cleans `/tmp/omp-send-context-firefox`, builds one unsigned ZIP there, and prints its path and SHA-256. Upload that printed ZIP to the AMO submission form. The generated ZIP is disposable; do not commit it unless the repository release policy explicitly requires checked-in artifacts.

## Signed pre-release validation

AMO version numbers are unique across listed and unlisted channels. Do not submit a version as unlisted and then re-submit that same version as listed; AMO rejects the second submission after the first version is consumed.

For a normal listed release, run the manual QA flow in a fresh profile from the checkout with `web-ext run` or a temporary add-on, then submit that version through the listed channel. This is source-equivalent QA at the listed version; it does not validate AMO signing or the final downloaded XPI.

If signed-XPI QA is required before a listed submission, use a unique pre-release version for the unlisted submission, install its signed XPI in a fresh profile, and run the manual QA flow. Bump the version for the listed release, rebuild it, and repeat the focused fresh-profile install check; never attempt to reuse the unlisted version for the listed channel.

With AMO API credentials configured locally:

```bash
 AMO_CHANNEL=unlisted npm run sign:firefox
```

The signing script requires a clean Git worktree; it stages a temporary Firefox source tree and injects the full source commit into the exported debug log.

Do not submit the listed release until the selected QA path passes. Record whether the listed artifact was QA-tested directly or followed a distinct signed unlisted pre-release.

## Submit through AMO

1. Sign in to the [AMO Developer Hub](https://addons.mozilla.org/developers/).
2. Choose **Submit a New Add-on** for the first release, or open the existing add-on for a new version.
3. Upload the ZIP path printed by `npm run package:firefox` from `/tmp/omp-send-context-firefox/`.
4. Complete the listing metadata, support URL, privacy/data-collection declarations, and source-code submission requested by AMO.
5. Keep the stable extension ID unchanged.
6. Submit for signing/review. Record the AMO add-on URL and submitted version in the release record.

For repeatable command-line submission, configure the AMO API credentials through a local secret manager or ignored shell environment variables. Use the names below in `.envrc`; they are local aliases, not AMO-required variable names:

```bash
export AMO_API_ISSUER='your-AMO-issuer'
export AMO_API_SECRET='your-AMO-secret'
```

Submit the listed add-on with:

```bash
npm run sign:firefox
```

The script reads `AMO_API_ISSUER` and `AMO_API_SECRET`, passes them to web-ext through `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, applies [`firefox-amo-metadata.json`](../firefox-amo-metadata.json), excludes the Linux native-messaging host, and never prints the credentials.

Do not paste credentials into issue, pull-request, or release notes. If AMO requires human review, the release remains pending until AMO reports the signed/public result.

## Post-publish verification

1. Poll the AMO listing until the new version is visible.
2. In a fresh Firefox profile, install the published AMO add-on rather than the temporary checkout.
3. Confirm **about:addons** shows the expected extension name and version.
4. Install and register the matching Linux native-messaging host using the [Firefox setup guide](/docs/product/firefox.md#install-the-linux-native-messaging-host). Require native delivery to report `native:succeeded`.
5. Start a fresh OMP process. Firefox may pick up the manifest and proxy registration live; reload the add-on or fully restart Firefox if needed. Run the [Firefox Manual QA](../qa-scenarios/firefox.md) test cases 1–4. Require `native:succeeded` for native-delivery cases.
6. Confirm test case 5 separately by temporarily making the Linux Firefox native messaging host unavailable and verifying the exact clipboard fallback.
7. Record the AMO URL, visible version, Firefox version, OMP version, Linux native-host version, host-install command result, and PASS/FAIL/BLOCKED results.

## Rollback

If the published add-on is defective:

1. Disable or unpublish the affected AMO version according to AMO’s current controls.
2. Restore the last known-good native host and OMP plugin versions.
3. Open a corrective issue and release a higher Firefox version; do not reuse the published version number.
4. Repeat linting, fresh-profile installation, and the manual QA flow before republishing.
