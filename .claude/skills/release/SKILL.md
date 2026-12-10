---
name: release
description: Cut and ship a DeepSeek Moby release end to end — pre-flight everything only a release exercises (version artifacts, real-API e2e and the wire-id gate, open runtime alerts, and the tag-only release workflow's runners, action tags, Marketplace token and native prebuilds), then tag, watch the six-platform publish, verify the Marketplace listing, and record it in the tracker. Run when preparing any release, including a security patch; it reports everything still outstanding before it tags.
---

# /release — ship a release

The project is **feature-frozen** (CLAUDE.md, 2026-12-10), so releases are
security patches: `/dep-audit` → patch-version bump → `/release`.

Four phases: **Pre-flight**, **Cut**, **Watch**, **Verify & record**.

Rules that override everything below:

1. **Never tag with a ✗ in pre-flight.** Print the checklist, name the
   blockers, stop. The tag publishes to the Marketplace (`release.yml` fires on
   `push: tags: v*`), and a published version number can't be reused.
2. **Look outward, not just inward.** Most of what breaks a release here is
   drift outside the repo: GitHub moving `ubuntu-latest`, an action tag, an
   expired Marketplace token, DeepSeek renaming a model. `release.yml` runs
   only on tags, so it is unproven until the moment it matters — pre-flight
   checks what it depends on before then.

## 1. Pre-flight

### Tree and CI

```bash
git fetch origin && git status -sb       # clean, and main == origin/main
gh run list --branch main --limit 1 --json headSha,status,conclusion
```

CI must be green on the exact HEAD you will tag. Push first and wait if not.

### Version artifacts

Four places carry the version and nothing derives them from each other:
`package.json`, `package-lock.json` (two fields), the README's
`<h2 align="center">vX.Y.Z</h2>`, and a dated `## [X.Y.Z] - YYYY-MM-DD`
heading as the first versioned entry in `CHANGELOG.md`, just under
`## [Unreleased]`.

```bash
npm version X.Y.Z --no-git-tag-version   # the first two
npx vitest run tests/integration/release-metadata.test.ts   # all four agree
```

### Gates

```bash
npm run typecheck && npm run compile
npm run test:all && npm run test:all     # twice; ledgered flakes (CLAUDE.md Active Bugs) get one re-run
npm run test:e2e                         # full tier — real DeepSeek tokens, ~10 min
```

- The full tier must report **0 skipped**. The real-API specs self-skip without
  `DEEPSEEK_API_KEY`, silently — a skip means they didn't run.
- [release-wire-ids.spec.ts](../../../tests/e2e/release-wire-ids.spec.ts) checks
  every built-in model id against DeepSeek's live `/models`. A failure is
  upstream drift, not a test bug. Before changing anything, probe what each old
  id now answers as (the response's `model` field) and whether it still answers
  at all; then rename (`wireModelId`) or record the alias. It fired for 0.9.2,
  when V4.1 Flash shipped as `deepseek-flash`.
- The e2e run rewrites `tests/e2e/goldens/*.png` every time. The JSON goldens
  are the assertion; discard PNG churn (`git checkout -- tests/e2e/goldens/`)
  unless a JSON golden changed.

### Alerts

```bash
gh api repos/LoganBresnahan/DeepSeek-Moby/dependabot/alerts --paginate \
  --jq '.[] | select(.state=="open") | "#\(.number) \(.dependency.package.name) \(.dependency.scope) \(.security_advisory.severity)"'
```

No open **runtime**-scope alert may ship — run `/dep-audit` first. Open
**dev**-scope alerts don't block; under the freeze they're dismissed as
tolerable risk (they never reach the VSIX).

### The tag-only workflow (`.github/workflows/release.yml`)

- **Runners** — every `runs-on` label must exist and not be on its way out:
  `gh api repos/actions/runner-images/readme --jq .content | base64 -d | grep -E '^\| '`.
  GitHub keeps two GA images per OS and starts retiring the oldest when a new
  one goes GA. (`ubuntu-latest` moved to 26.04 in Nov 2026; the workflows are
  pinned to `ubuntu-24.04`, retired once Ubuntu 28.04's image goes GA.)
- **Action tags** — every `uses: owner/repo@tag` must resolve:
  `gh api repos/<owner>/<repo>/git/ref/tags/<tag> --jq .ref`. Keep
  `upload-artifact` / `download-artifact` a matched pair. This proves the tag
  exists, not that it behaves — the release run is still its first real test.
- **Marketplace token** — `gh secret list` shows when `VSCE_PAT` was last set.
  Azure DevOps PATs expire (30-day default, one-year maximum) and GitHub can't
  show the expiry. If it can't be confirmed, say so in the report: an expired
  token fails every platform's publish (the GitHub Release is still created).
- **Native prebuilds** — `ls node_modules/@signalapp/sqlcipher/prebuilds` must
  list all six targets. Every platform's VSIX is built on one Linux runner by
  deleting the other prebuilds and running `vsce package --target`; a missing
  one ships a VSIX that can't open its database.

### Docs

The CHANGELOG entry is written for users; the README notice is current (the
Marketplace page renders the *packaged* README, so it only changes on release);
CLAUDE.md has a release section listing the gates actually run.

### Report

```
RELEASE PRE-FLIGHT  vX.Y.Z @ <sha>
  ✓|✗ tree clean · main == origin · CI green on HEAD
  ✓|✗ version artifacts agree (release-metadata 6/6)
  ✓|✗ typecheck · compile · test:all ×2 · test:e2e <passed>/<total>, 0 skipped
  ✓|✗ wire ids vs live /models
  ✓|✗ no open runtime-scope alerts (<n> dev open)
  ✓|✗ runners · action tags · VSCE_PAT set <date> · six prebuilds
  ✓|✗ changelog · README notice · tracker
  BLOCKERS  <list, or none>
```

## 2. Cut

A lightweight tag on main's HEAD, like every prior release:

```bash
git tag vX.Y.Z && git push origin vX.Y.Z
```

## 3. Watch

```bash
gh run list --workflow=release.yml --limit 1 --json databaseId,headBranch,status
gh run watch <run-id> --exit-status
```

Eight jobs: `test`; six `publish (<target>)` — despite the name these only
package and upload; and `release`, which publishes each VSIX to the Marketplace
and then creates the GitHub Release (`if: always()`, so it exists even when a
publish fails).

If some platforms fail to publish, fix the cause (usually `VSCE_PAT`: new token
→ `gh secret set VSCE_PAT`), then `gh run rerun <run-id> --failed`, or publish
by hand from the release assets:

```bash
gh release download vX.Y.Z --pattern '<vsix>'
npx @vscode/vsce publish --packagePath '<vsix>'
```

## 4. Verify & record

```bash
gh release view vX.Y.Z --json assets --jq '.assets[].name'    # six VSIXes
npx -y @vscode/vsce show LoganBresnahan.deepseek-moby --json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s).versions;console.log(v[0].version,v.filter(x=>x.version===v[0].version).map(x=>x.targetPlatform).sort().join(" "))})'
```

- The Marketplace must list the new version for all six target platforms. The
  gallery lags the publish by several minutes while it verifies the package
  (8 for 0.9.1, 6 for 0.9.2): poll, don't conclude the publish failed.
- Dependabot closes lockfile-fixed alerts once they're on main, and the rescan
  often opens new dev-scope ones — re-run the alert query.
- Mark the CLAUDE.md release section SHIPPED with the run link and the gates,
  then commit and push.
