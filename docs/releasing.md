---
description: How agentplan versions, tags, and releases itself with bumpy, and how release.ts attaches the downloadable CLI assets afterward.
---

# Releasing

agentplan is not published to npm. `bumpy` (`@varlock/bumpy`) owns version bumping, `CHANGELOG.md`, the git tag, and the GitHub release itself. `scripts/release/release.ts` builds and attaches the actual downloadable assets (tarball, sha256 sidecar, manifest, `install.sh`) onto the release bumpy already created.

## The flow

Merging to `main` releases directly — there is no intermediate "Version Packages" PR.

1. A contributor runs `yarn bumpy add` to describe their change. This creates a bump file under `.bumpy/`, which must be committed with the PR. The `bumpy-check` job in [`ci.yml`](../.github/workflows/ci.yml) enforces this on every pull request.
2. Merging that PR to `main` triggers [`release.yml`](../.github/workflows/release.yml), which runs `bumpy ci release --auto-publish`. In one run, this bumps `package.json`'s version and `CHANGELOG.md`, commits and pushes that version bump straight to `main`, then creates the git tag and the GitHub release with changelog-based notes. No Version Packages PR, no separate merge step.
3. When that run cut a new version, the **same `release.yml` job** then runs `release.ts --publish --upload` to build the tarball/sha256/manifest/`install.sh` and attach them onto the release bumpy just created (`gh release upload --clobber`). Keeping the version release and asset upload in one job gives maintainers one run to inspect or retry.

No npm publish happens anywhere in this pipeline — agentplan is not an npm package.

### The `private` + `publishCommand` nuance

agentplan's `package.json` has `"private": true`, and bumpy normally skips private packages entirely: no version-driven tag push, no GitHub release. `.bumpy/_config.json` gives the `agentplan` package a `publishCommand: "true"` — a no-op shell command — purely to opt it into bumpy's tag/release path. bumpy itself still creates the tag and the GitHub release; the no-op command never builds anything or touches GitHub. The CLI assets are then attached by the same `release.yml` job (step 3 above).

## Permissions and dependencies

Development and validation use public dependencies. The workflows use pinned `actions/setup-node`, enable Corepack, and run `HUSKY=0 yarn install --immutable`. No private setup action or registry token is required. The Bumpy check uses the default `GITHUB_TOKEN`; fork PRs pass `--comment false` so the check does not need to write a PR comment.

Publishing uses the repository secret `CI_PAT`. Its identity must have permission to push version commits to protected `main`, create tags and releases, and upload release assets. The checkout and automatic release steps use that token. Manual asset repair still uses `CI_PAT` for checkout, then uses the workflow's default `GITHUB_TOKEN` with `contents: write` for upload. Keep this publishing credential restricted to the release workflow; contributors do not need it to install, build, or check Agentplan.

The publication destination remains `getcircuit/agentplan`. Adding a license does not change the repository's private visibility, and no npm publish is configured.

## License contents

Every release tarball includes `LICENSE` and `THIRD_PARTY_NOTICES.md`. The package-shape integration test checks that both files are packed. When updating a dependency that contributes code to the CLI or dashboard, update its version and upstream notice in `THIRD_PARTY_NOTICES.md` before releasing. The dashboard's bundled runtime dependencies need notices even though they are declared as development dependencies for the build.

## Repairing a release's assets

If a release ever lands without its assets (or they need rebuilding), run the `🐸 release` workflow manually: Actions → 🐸 release → Run workflow, with the release tag (e.g. `agentplan@0.4.0`) as the `tag` input. The `workflow_dispatch` path skips bumpy and only builds + uploads assets onto that existing release.

## Local commands

- `node scripts/release/release.ts --dry-run` — preview the create-mode asset build (tarball, sha256, manifest) without creating anything.
- `node scripts/release/release.ts --dry-run --upload` — preview the upload-mode asset build, printing the `gh release upload` plan against an existing release instead of a create.
- `node scripts/release/release.ts --publish` (aliased as `yarn release`) — manually create a GitHub release and upload assets to it. This is the pre-bumpy path, kept as a fallback for ad-hoc or manual releases; it's not part of the automated bumpy-driven flow above.
- `yarn bumpy status` — show pending bump files and the release plan they'd produce.
