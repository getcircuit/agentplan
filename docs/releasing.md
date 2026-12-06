---
description: 'How agentplan versions, tags and releases itself with bumpy, and how release.ts attaches the downloadable CLI assets before the release goes public.'
---

# Releasing

agentplan is not published to npm. `bumpy` (`@varlock/bumpy`) bumps the version, writes `CHANGELOG.md`, creates the git tag, and creates the GitHub release as a draft. `scripts/release/release.ts` builds the downloadable assets and uploads them to that draft, and bumpy publishes the draft only after the upload succeeds.

## Release flow

```mermaid
flowchart LR
  PR["PR + .bumpy/*.md"] --> M[merge to main]
  M --> P["release.yml: bumpy ci plan"]
  P -->|work pending| R["bumpy ci release: version commit, draft release"]
  R --> U["publishCommand: release.ts --upload: tarball, sha256, manifest, install.sh"]
  U -->|succeeded| F["bumpy publishes the release, pushes the tag"]
  U -->|failed| D["release stays a draft; job fails"]
```

Every pull request into `main` carries a bump file from `yarn bumpy add`. The `bumpy-check` job in [`ci.yml`](../.github/workflows/ci.yml) fails a pull request into `main` without one. Its `Validate` job also runs the release dry run, so a guide or notice missing from the packed tarball fails the pull request. Merging runs [`release.yml`](../.github/workflows/release.yml): when bump files are pending, one job pushes the version commit to `main`, creates a draft release, uploads the assets to it, and publishes it. There is no "Version Packages" pull request.

`package.json` is `"private": true`, and bumpy skips private packages unless they define a `publishCommand`. `.bumpy/_config.json` sets it to `node scripts/release/release.ts --publish --upload`. bumpy runs it from the repository root with the job's environment, after the version commit and the draft exist, so `release.ts` reads the new version from `package.json` and uploads to the `agentplan@<version>` draft. The command must never create a release itself, or it would collide with bumpy's draft.

## Credentials

Checks need no secrets; the Bumpy check uses the default `GITHUB_TOKEN`. Publishing uses the repository secret `CI_PAT`, whose identity must be able to push to protected `main`, create tags and releases, and upload assets. Keep it restricted to the release workflow.

## License notices

Every tarball includes `LICENSE` and `THIRD_PARTY_NOTICES.md`; `test/package-shape.integration.test.ts` checks both. When a dependency bundled into the CLI or dashboard changes, update its entry in `THIRD_PARTY_NOTICES.md` before releasing. Dashboard dependencies need notices even though they are development dependencies.

## Repairing a release's assets

If the asset build fails, the release stays a draft, its tag is not pushed, and the workflow fails. Fix the cause and merge the fix with an empty bump file (`yarn bumpy add --empty`): that run finds the untagged version, uploads the assets to the same draft, and publishes it. Do this before merging a real bump file, because when bumpy cuts a newer version it publishes any older draft as superseded, without assets.

To rebuild the assets of a release that is already public, run the `🐸 Release` workflow manually with the release tag, for example `agentplan@0.4.0`, as the `tag` input. That path skips bumpy and only builds and uploads the assets.

## Local commands

- `yarn release:dry` previews the asset build without creating anything; add `--upload` to `node scripts/release/release.ts --dry-run` to preview an upload to an existing release.
- `yarn bumpy status` shows pending bump files and the release they would produce.
- `yarn release` creates a GitHub release and uploads assets by hand. It is a fallback outside the automated flow.
