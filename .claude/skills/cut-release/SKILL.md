---
name: cut-release
description: Use when shipping a new version of the desktop app to users, cutting or publishing a release, building installers, or getting a fix out to installed copies through the auto-updater. Also when a published release did not reach users, a release build is stuck or cancelled, or installed copies are not updating themselves.
---

# Cut an app release

A release is a `vX.Y.Z` tag on `main`. The tag alone triggers `.github/workflows/desktop.yml`
(name: `Desktop`), which builds the engine bundle from that same commit, packages the
desktop shell around it, signs and notarizes the Mac app, and publishes a GitHub Release
on `teoaliano/Unframed`. No pull request is needed to release: tagging is not a code
change.

The tag is the app version. The build passes it to electron-builder
(`-c.extraMetadata.version`), so `app.getVersion()`, `latest-mac.yml` and `latest.yml` all
carry it. `apps/desktop/package.json` says `0.0.0` on purpose: it is a placeholder for
local, PR and dispatch builds, and nothing bumps it. The engine number in
`packages/engine/package.json` and `ENGINE_VERSION` is a plain label the updater never
compares.

## 1. Check that main is green

```bash
gh auth switch --user teoaliano
git fetch origin --tags
gh run list --repo teoaliano/Unframed --branch main --event push --limit 4 --json databaseId,workflowName,conclusion,headSha
git rev-parse origin/main
gh release view --repo teoaliano/Unframed --json tagName -q .tagName    # the latest Release
```

Done when the newest `CI` run on `main` has conclusion `success` and its `headSha` is
`origin/main`. Whatever is on `main` is what users get; a tag build is not the place to
discover a broken `main`. If it is red, fix it by PR first.

Pick `X.Y.Z` above the latest Release. The `draft` job refuses a tag that is not plain
`vX.Y.Z` or not higher than the latest Release (`apps/desktop/build/release-version.js`).

## 2. Tag

```bash
git tag vX.Y.Z origin/main
git push origin vX.Y.Z
```

## 3. Watch the build

Resolve the run ID first: `gh run watch` with no ID prompts and hangs a non-interactive
session. Filter by the tag, not just the newest run.

```bash
RUN=$(gh run list --repo teoaliano/Unframed --workflow Desktop --limit 20 --json databaseId,headBranch -q '[.[] | select(.headBranch == "vX.Y.Z")][0].databaseId')
gh run watch "$RUN" --repo teoaliano/Unframed --exit-status
```

The jobs: `engine` builds the bundle (needs the `TLDRAW_LICENSE_KEY` secret on a tag),
`draft` checks the version and opens a draft Release, `build` packages mac and win,
proves the packaged engine starts and the feed carries the tag's version, and attaches
each platform's installers to the draft, feed file last. `publish` checks both
`latest-mac.yml` and `latest.yml` are there and only then publishes. Installed copies
never see a half-attached Release.

Notarization can sit in Apple's queue: the job's 90-minute ceiling exists because a first
submission once took 52 minutes. Slow is not the same as broken.

### Recovery

- **No run appears within about 2 minutes of a push or tag.** Check GitHub Actions:
  `curl -s https://www.githubstatus.com/api/v2/components.json | jq '.components[] | select(.name == "Actions") | .status'`.
  If it is not `operational`, poll it; the moment it is, re-trigger: on a PR branch push
  an empty commit (`git commit --allow-empty -m "Re-run CI"`), for an existing run
  `gh run rerun <id>`, for a tag whose push never started a run
  `gh workflow run Desktop --ref vX.Y.Z`. Never move a tag.
- **The mac job is cancelled with "The job was not acquired by Runner".** Rerun only the
  failed jobs of the same run: `gh run rerun <id> --failed`. Safe while the Release is
  still a draft.
- **Any other failure on a tag.** The draft stays a draft. Fix by PR, then tag the next
  patch version.
- **Watch every rerun by ID**: `gh run watch <id> --repo teoaliano/Unframed --exit-status`.

## Where a pull request is still needed

Any change to code, workflows or `apps/desktop/package-lock.json` lands by PR. Merge it
with `gh pr merge <n> --auto --merge` so it lands the moment the checks pass.

When the engine's runtime dependencies change, the shell's lockfile must follow in the
same PR: run `pnpm build` at the root, then `npm install` in `apps/desktop`, and commit
`apps/desktop/package-lock.json`. The Desktop workflow's "installed engine dependencies"
step fails otherwise, because `npm ci` would quietly install the old ones.

**What a PR build cannot prove: signing.** electron-builder refuses to code sign a pull
request build, deliberately. A green PR proves the engine builds, the app packages and
the packaged engine starts; it proves nothing about signatures or notarization. Those are
only exercised on a tag or a manual dispatch.

## 4. Verify the Release, because the updater fails silently

The app logs update errors and carries on by design. A broken feed looks exactly like a
working one: CI green, installers attached, every installed copy quietly never updating.

```bash
gh release view vX.Y.Z --repo teoaliano/Unframed
```

Check all of:

- **Published, not a draft, not a prerelease.** The `publish` job flips the draft; if it
  did not run, nothing reached users. `electron-updater` reads `/releases/latest`, which
  shows neither drafts nor prereleases.
- **A macOS ZIP is attached, not only the DMG.** The app installs updates by unpacking
  the ZIP, and `electron-updater` explicitly refuses `dmg` and `pkg`. With no ZIP every
  check throws `ERR_UPDATER_ZIP_FILE_NOT_FOUND`. CI asserts this against
  `latest-mac.yml`, but confirm it on the Release itself.
- **The Windows `.exe` is attached**, and `latest.yml` / `latest-mac.yml` are there, each
  saying `version: X.Y.Z`.
- **It is on `teoaliano/Unframed`.** That is the repo the updater downloads from, without
  credentials. A Release anywhere else is invisible to installed copies.

## 5. Verify the installers by hand

- **Gatekeeper has a trap.** A locally built app is already trusted on the machine that
  built it, so testing there proves nothing. Download the released DMG onto a Mac that
  has never seen it. `codesign -dv --verbose=4` and `spctl -a -vvv -t exec` on the
  installed app are quick confirmations; the download is the check that counts.
- **Windows:** download on the PC, see what SmartScreen actually does, then install and
  launch.
- **The app itself:** launches; a generation lands in `~/Pictures/Unframed`; the key is
  written to the userData folder and not into the bundle; reveal opens Finder; quitting
  kills the engine (confirm with `ps`, do not assume); a second launch focuses the
  existing window.
- **Auto-update cannot be faked.** The only proof is installing one version, shipping the
  next, and watching the installed copy update itself. Do that locally before tagging
  anything that touches `apps/desktop/src`:

  ```bash
  pnpm install && pnpm build          # at the repository root: writes dist/, the engine
  cd apps/desktop && npm ci
  node e2e/update.mjs                 # builds two signed versions (90.0.0, 90.0.1) and updates one to the other
  ```

  It needs the signing identity in the keychain, quits nothing for you
  (`/Applications/Unframed.app` must not be running), opens test windows while it runs,
  and writes `result.json` plus every log to a `run-*` folder. Exit code 0 means the new
  version landed on disk. Run it with Unframed's "Allow in the Background" switched
  **off** in System Settings > General > Login Items: that is the state a user's Mac is
  in, and the update must not depend on it.

### Where the update logs are

- The app: `~/Library/Application Support/unframed-app/logs/main.log` (Windows:
  `%APPDATA%\unframed-app\logs\main.log`). electron-updater writes here too.
- A failed install leaves `desktop-update-install.json` in the same userData folder; the
  next launch reads it and says the update did not apply.
- macOS force-quitting a helper at app exit shows up in the system log:
  `/usr/bin/log show --style compact --last 30m --predicate 'process == "loginwindow" AND eventMessage CONTAINS "libquit"'`

## Release traps

- **A draft is invisible to the updater.** CI publishes only after both platforms are
  attached; never publish a draft by hand while a platform is missing.
- **A macOS Release needs the ZIP.** The DMG alone fails every update check.
- **Only `v*` tags become Releases.** A Release on any other tag becomes the latest
  Release the updater sees and breaks the update check for everyone.
- **`spctl` does not verify the DMG.** electron-builder does not sign it, so `spctl`
  reports "no usable signature" even when it is stapled. Check the DMG's ticket with
  `xcrun stapler validate dist/*.dmg`, and use `spctl` on the `.app` only.
- **PR builds are never signed.** Signing and notarization are only proven on a tag or a
  manual dispatch.
- **Never move a tag.** A tag names the build that was published. If a tag build fails,
  fix forward with the next patch version; do not delete, re-point or re-push the tag.
  A re-push reruns the build over a Release that already exists.

## Common mistakes

| Mistake | What happens |
| --- | --- |
| Tagging a version at or below the latest Release | The `draft` job refuses it; nothing is built |
| Bumping `apps/desktop/package.json` or the engine number to release | Ships nothing: the tag is the version |
| Leaving the Release a draft or marking it prerelease | Invisible to the updater; every copy silently stops updating |
| A macOS Release with only a DMG | `ERR_UPDATER_ZIP_FILE_NOT_FOUND` on every check, logged and swallowed |
| Changing engine dependencies without the shell's lockfile | The Desktop build fails at the dependency check |
| Trusting a green PR as proof of signing | PR builds are never signed; only tags and dispatches are |
| Testing Gatekeeper on the build machine | Already trusted there; proves nothing |
| Tagging a `main` whose last CI run was red | A broken `main` becomes a broken installer |
| Moving a tag after it was pushed | Re-runs the build over a published Release; fix forward instead |
| Waiting on a run that never started | Check githubstatus.com for Actions and re-trigger once it is back |
