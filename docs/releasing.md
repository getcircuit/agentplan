---
description: 'How agentplan versions, tags and releases itself with bumpy, and how release.ts attaches the downloadable CLI assets.'
---

# Releasing

agentplan is not published to npm. `bumpy` (`@varlock/bumpy`) bumps the version, writes `CHANGELOG.md`, and creates the git tag and the GitHub release. `scripts/release/release.ts` then builds the downloadable assets and attaches them to that release.

## Release flow

```mermaid
flowchart LR
  PR["PR + .bumpy/*.md"] --> M[merge to main]
  M --> P["release.yml: bumpy ci plan"]
  P -->|work pending| R["bumpy ci release: version commit, tag, GitHub release"]
  R --> U["release.ts --upload: tarball, sha256, manifest, install.sh"]
```

Every pull request into `main` carries a bump file from `yarn bumpy add`. The `bumpy-check` job in [`ci.yml`](../.github/workflows/ci.yml) fails a pull request into `main` without one. Merging runs [`release.yml`](../.github/workflows/release.yml): when bump files are pending, one job pushes the version commit to `main`, creates the tag and release, and uploads the assets. There is no "Version Packages" pull request.

`package.json` is `"private": true`, and bumpy skips private packages unless they define a `publishCommand`. `.bumpy/_config.json` sets it to `"true"`, a no-op, so bumpy still tags and releases. The command must never build or create a release itself, or it would collide with bumpy's release.

## Credentials

Checks need no secrets; the Bumpy check uses the default `GITHUB_TOKEN`. Publishing uses the repository secret `CI_PAT`, whose identity must be able to push to protected `main`, create tags and releases, and upload assets. Keep it restricted to the release workflow.

## License notices

Every tarball includes `LICENSE` and `THIRD_PARTY_NOTICES.md`; `test/package-shape.integration.test.ts` checks both. When a dependency bundled into the CLI or dashboard changes, update its entry in `THIRD_PARTY_NOTICES.md` before releasing. Dashboard dependencies need notices even though they are development dependencies.

## Repairing a release's assets

If a release lands without its assets, run the `🐸 Release` workflow manually with the release tag, for example `agentplan@0.4.0`, as the `tag` input. That path skips bumpy and only builds and uploads the assets.

## Local commands

- `yarn release:dry` previews the asset build without creating anything; add `--upload` to `node scripts/release/release.ts --dry-run` to preview an upload to an existing release.
- `yarn bumpy status` shows pending bump files and the release they would produce.
- `yarn release` creates a GitHub release and uploads assets by hand. It is a fallback outside the automated flow.
