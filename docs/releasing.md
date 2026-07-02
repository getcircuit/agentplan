---
description: How agentplan versions, tags, and releases itself with bumpy, and how release.ts attaches the downloadable CLI assets afterward.
---

# Releasing

agentplan is not published to npm. `bumpy` (`@varlock/bumpy`) owns version bumping, `CHANGELOG.md`, the git tag, and the GitHub release itself. `scripts/release/release.ts` builds and attaches the actual downloadable assets (tarball, sha256 sidecar, manifest, `install.sh`) onto the release bumpy already created.

## The flow

Merging to `main` releases directly — there is no intermediate "Version Packages" PR.

1. A contributor runs `bumpy add` (or `npx @varlock/bumpy add`) to describe their change. This creates a bump file under `.bumpy/`, which must be committed with the PR. The `bumpy-check` job in [`ci.yml`](../.github/workflows/ci.yml) enforces this on every pull request.
2. Merging that PR to `main` triggers [`release.yml`](../.github/workflows/release.yml), which runs `bumpy ci release --auto-publish`. In one run, this bumps `package.json`'s version and `CHANGELOG.md`, commits and pushes that version bump straight to `main`, then creates the git tag and the GitHub release with changelog-based notes. No Version Packages PR, no separate merge step.
3. That release's `published` event triggers [`release-assets.yml`](../.github/workflows/release-assets.yml), which checks out the release tag and runs `release.ts --upload` to build the tarball/sha256/manifest/`install.sh` and attach them onto the release bumpy just created (`gh release upload --clobber`).

No npm publish happens anywhere in this pipeline — agentplan is not an npm package.

### The `private` + `publishCommand` nuance

agentplan's `package.json` has `"private": true`, and bumpy normally skips private packages entirely: no version-driven tag push, no GitHub release. `.bumpy/_config.json` gives the `agentplan` package a `publishCommand: "true"` — a no-op shell command — purely to opt it into bumpy's tag/release path. bumpy itself still creates the tag and the GitHub release; the no-op command never builds anything or touches GitHub, so it can't race bumpy's own release creation. Assets are attached separately by `release-assets.yml`, as described above.

## Manual prerequisite: `BUMPY_GH_TOKEN`

A human must create a `BUMPY_GH_TOKEN` repository secret before the automated flow works end to end. `ci release --auto-publish` pushes the version-bump commit straight to `main` and then creates a release; without a token that bypasses GitHub's default-token restrictions, that push can still fail to trigger downstream automation that depends on non-default-token pushes.

Use a fine-grained PAT scoped to this repo only, with Contents (read/write) and Pull requests (read/write) permissions, or a GitHub App installation token. See bumpy's own [GitHub Actions setup guide](https://github.com/dmno-dev/bumpy/blob/main/docs/github-actions.md) for the full walkthrough, or run `npx @varlock/bumpy ci setup` for interactive guidance.

No npm token, npm trusted publisher, or OIDC setup is needed anywhere in this pipeline.

## Local commands

- `node scripts/release/release.ts --dry-run` — preview the create-mode asset build (tarball, sha256, manifest) without creating anything.
- `node scripts/release/release.ts --dry-run --upload` — preview the upload-mode asset build, printing the `gh release upload` plan against an existing release instead of a create.
- `node scripts/release/release.ts --publish` (aliased as `yarn release`) — manually create a GitHub release and upload assets to it. This is the pre-bumpy path, kept as a fallback for ad-hoc or manual releases; it's not part of the automated bumpy-driven flow above.
- `npx bumpy status` — show pending bump files and the release plan they'd produce.
