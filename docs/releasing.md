---
description: How agentplan versions, tags, and releases itself with bumpy, and how release.ts attaches the downloadable CLI assets afterward.
---

# Releasing

agentplan is not published to npm. `bumpy` (`@varlock/bumpy`) owns version bumping, `CHANGELOG.md`, the git tag, and the GitHub release itself. `scripts/release/release.ts` builds and attaches the actual downloadable assets (tarball, sha256 sidecar, manifest, `install.sh`) onto the release bumpy already created.

## The flow

Merging to `main` releases directly — there is no intermediate "Version Packages" PR.

1. A contributor runs `bumpy add` (or `npx @varlock/bumpy add`) to describe their change. This creates a bump file under `.bumpy/`, which must be committed with the PR. The `bumpy-check` job in [`ci.yml`](../.github/workflows/ci.yml) enforces this on every pull request.
2. Merging that PR to `main` triggers [`release.yml`](../.github/workflows/release.yml), which runs `bumpy ci release --auto-publish`. In one run, this bumps `package.json`'s version and `CHANGELOG.md`, commits and pushes that version bump straight to `main`, then creates the git tag and the GitHub release with changelog-based notes. No Version Packages PR, no separate merge step.
3. When that run cut a new version, the **same `release.yml` job** then runs `release.ts --publish --upload` to build the tarball/sha256/manifest/`install.sh` and attach them onto the release bumpy just created (`gh release upload --clobber`). Building the assets in the same job avoids depending on a `release: published` trigger — the default `GITHUB_TOKEN` cannot fire downstream workflows, so a separate assets workflow would silently never run.

No npm publish happens anywhere in this pipeline — agentplan is not an npm package.

### The `private` + `publishCommand` nuance

agentplan's `package.json` has `"private": true`, and bumpy normally skips private packages entirely: no version-driven tag push, no GitHub release. `.bumpy/_config.json` gives the `agentplan` package a `publishCommand: "true"` — a no-op shell command — purely to opt it into bumpy's tag/release path. bumpy itself still creates the tag and the GitHub release; the no-op command never builds anything or touches GitHub. The CLI assets are then attached by the same `release.yml` job (step 3 above).

## No secret required

The whole flow runs on the workflow's default `GITHUB_TOKEN` (`contents: write`): bumpy pushes the version commit, tags, and creates the release with it, and the same job attaches the assets. No `BUMPY_GH_TOKEN`, PAT, npm token, npm trusted publisher, or OIDC setup is needed. (A `BUMPY_GH_TOKEN` PAT would only be needed if the release had to fire _other_ `release: published` workflows, which this pipeline deliberately avoids.)

## Repairing a release's assets

If a release ever lands without its assets (or they need rebuilding), run the `🐸 release` workflow manually: Actions → 🐸 release → Run workflow, with the release tag (e.g. `agentplan@0.4.0`) as the `tag` input. The `workflow_dispatch` path skips bumpy and only builds + uploads assets onto that existing release.

## Local commands

- `node scripts/release/release.ts --dry-run` — preview the create-mode asset build (tarball, sha256, manifest) without creating anything.
- `node scripts/release/release.ts --dry-run --upload` — preview the upload-mode asset build, printing the `gh release upload` plan against an existing release instead of a create.
- `node scripts/release/release.ts --publish` (aliased as `yarn release`) — manually create a GitHub release and upload assets to it. This is the pre-bumpy path, kept as a fallback for ad-hoc or manual releases; it's not part of the automated bumpy-driven flow above.
- `npx bumpy status` — show pending bump files and the release plan they'd produce.
