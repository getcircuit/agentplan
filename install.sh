#!/bin/sh
# agentplan self-hosted installer bootstrap.
#
# This is a small, auditable shell shim. It only resolves the release, downloads
# and verifies the CLI tarball, extracts it, and hands off to
# `agentplan install-self`, which owns the install layout, bin-dir selection,
# and PATH guidance. All real logic lives in TypeScript (compiled to
# dist/cli.mjs). agentplan was never distributed via `npm install -g`, so there
# is no global install to remove.
#
# When the chosen bin dir is not on PATH, the installer configures PATH
# automatically by writing a marked block into your shell rc, so a new terminal
# picks agentplan up without editing dotfiles. Pass `--no-modify-path` to skip
# that and print manual PATH guidance instead.
#
# Usage:
#   gh release download -R getcircuit/agentplan -p install.sh -O - | sh
#   gh release download -R getcircuit/agentplan -p install.sh -O - | sh -s -- --bin-dir ~/bin
#   gh release download -R getcircuit/agentplan -p install.sh -O - | sh -s -- --version 1.2.3
#   gh release download -R getcircuit/agentplan -p install.sh -O - | sh -s -- --no-modify-path
#
# Pin a version with `--version <v>` (passed after `sh -s --`) or the
# AGENTPLAN_VERSION env var on the `sh` that runs this script. NOTE: setting
# AGENTPLAN_VERSION on the LEFT of the pipe (the `gh` process) does NOT reach
# this script. Use one of:
#   gh release download -R getcircuit/agentplan -p install.sh -O - | sh -s -- --version 1.2.3
#   gh release download -R getcircuit/agentplan -p install.sh -O - | AGENTPLAN_VERSION=1.2.3 sh
set -eu

# Repository that publishes agentplan release assets.
REPO="${AGENTPLAN_REPO:-getcircuit/agentplan}"

# Parse a leading `--version <v>` pin and consume it so it is not forwarded to
# `agentplan install-self`. Precedence: --version > AGENTPLAN_VERSION > latest.
# Stop at the first non-version flag; everything else flows through to
# install-self.
pinned_version=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      if [ "$#" -lt 2 ]; then
        echo "agentplan: --version requires a value, e.g. --version 1.2.3" >&2
        exit 1
      fi
      pinned_version="$2"
      shift 2
      ;;
    --version=*)
      pinned_version="${1#--version=}"
      shift
      ;;
    *)
      break
      ;;
  esac
done

# Prereq: GitHub CLI must be installed.
if ! command -v gh >/dev/null 2>&1; then
  echo "agentplan: GitHub CLI is required. Install it: brew install gh" >&2
  exit 1
fi

# Prereq: gh must be authenticated for the repo's host.
if ! gh auth status >/dev/null 2>&1; then
  echo "agentplan: GitHub CLI is not authenticated. Run: gh auth login" >&2
  exit 1
fi

# Prereq: Node 24+ must be available (the shipped dist targets node24).
if ! command -v node >/dev/null 2>&1; then
  echo "agentplan: Node.js 24+ is required but was not found on PATH." >&2
  exit 1
fi
# node --version prints like "v24.3.0"; strip the leading v and take the major.
node_major="$(node --version | sed 's/^v//' | cut -d. -f1)"
# Validate the major is all digits before the numeric comparison. Under `set -eu`
# a non-numeric value (an unexpected `node --version` shape) would otherwise abort
# with a cryptic "integer expression expected".
case "$node_major" in
  ''|*[!0-9]*)
    echo "agentplan: Node.js 24+ is required (found $(node --version))." >&2
    exit 1
    ;;
esac
if [ "$node_major" -lt 24 ]; then
  echo "agentplan: Node.js 24+ is required (found $(node --version))." >&2
  exit 1
fi

# Resolve the target tag and version. Precedence: --version, then
# AGENTPLAN_VERSION, then the latest release. --version/AGENTPLAN_VERSION take
# a bare version (e.g. "1.2.3"); bumpy's release tags are "agentplan@<version>"
# (see .bumpy/_config.json), so a pinned version is prefixed to build the tag.
# A stray leading "v" on the pinned input (e.g. --version v1.2.3) is stripped
# first so the tag is never "agentplan@v1.2.3".
if [ -n "$pinned_version" ]; then
  tag="agentplan@${pinned_version#v}"
elif [ -n "${AGENTPLAN_VERSION:-}" ]; then
  tag="agentplan@${AGENTPLAN_VERSION#v}"
else
  tag="$(gh release view -R "$REPO" --json tagName --jq .tagName)"
fi
# Strip the "agentplan@" tag prefix to recover the bare version used in asset
# names and manifest checks. Tolerate a tag that somehow lacks the prefix
# (e.g. an old pre-bumpy tag) by leaving it untouched instead of corrupting it.
case "$tag" in
  agentplan@*) version="${tag#agentplan@}" ;;
  *) version="$tag" ;;
esac

# Work in a temp directory; clean it up on any exit (do not exec, so the trap runs).
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

# Download the CLI tarball, its checksum sidecar, and the release manifest.
gh release download "$tag" -R "$REPO" \
  -p "agentplan-$version.tgz" \
  -p "agentplan-$version.tgz.sha256" \
  -p "agentplan-$version.release.json" \
  -D "$work"

# Verify tarball integrity from three independent sources, requiring all to
# agree: the manifest's cli.sha256, the .sha256 sidecar, and the locally
# computed hash. This detects corruption and release inconsistency (e.g. a
# tarball replaced without updating the manifest). It is NOT protection against
# a compromised release: the manifest and sidecar share the same trust root as
# the tarball. Signing is a future option.
tgz="$work/agentplan-$version.tgz"
manifest="$work/agentplan-$version.release.json"

# Sidecar format is "<hash>  <name>"; compare only the hash.
sidecar_sha="$(cut -d' ' -f1 < "$work/agentplan-$version.tgz.sha256")"

# Read cli.asset and cli.sha256 out of the release manifest. Node is a confirmed
# prereq, so a one-liner JSON read is portable and avoids brittle grep/sed.
manifest_sha="$(node -e 'const m=require(process.argv[1]);process.stdout.write((m.cli&&m.cli.sha256)||"")' "$manifest")"
manifest_asset="$(node -e 'const m=require(process.argv[1]);process.stdout.write((m.cli&&m.cli.asset)||"")' "$manifest")"

if [ -z "$manifest_sha" ]; then
  echo "agentplan: release manifest is missing cli.sha256. Aborting." >&2
  exit 1
fi
if [ "$manifest_asset" != "agentplan-$version.tgz" ]; then
  echo "agentplan: manifest cli.asset ($manifest_asset) does not match agentplan-$version.tgz. Aborting." >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tgz" | cut -d' ' -f1)"
elif command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tgz" | cut -d' ' -f1)"
else
  echo "agentplan: need shasum or sha256sum to verify the download." >&2
  exit 1
fi

# Require manifest sha256 == sidecar hash == computed hash.
if [ "$manifest_sha" != "$sidecar_sha" ]; then
  echo "agentplan: manifest cli.sha256 does not match the .sha256 sidecar. Aborting." >&2
  echo "  manifest: $manifest_sha" >&2
  echo "  sidecar:  $sidecar_sha" >&2
  exit 1
fi
if [ "$sidecar_sha" != "$actual" ]; then
  echo "agentplan: checksum mismatch for agentplan-$version.tgz. Aborting." >&2
  echo "  expected: $sidecar_sha" >&2
  echo "  actual:   $actual" >&2
  exit 1
fi

# Defense in depth: inspect the entry list and reject anything that could escape
# the extraction dir BEFORE extracting. The sha was already verified above (that
# is the real boundary); this never runs ahead of verification. Reject absolute
# paths, any ".." segment, and any entry not rooted under "package/".
entries="$(tar -tzf "$tgz")"
printf '%s\n' "$entries" | while IFS= read -r entry; do
  [ -z "$entry" ] && continue
  case "$entry" in
    /*)
      echo "agentplan: refusing to extract unsafe tarball entry (absolute path): $entry" >&2
      exit 1
      ;;
    ..|../*|*/../*|*/..)
      echo "agentplan: refusing to extract unsafe tarball entry (path traversal): $entry" >&2
      exit 1
      ;;
    package|package/|package/*) : ;;
    *)
      echo "agentplan: refusing to extract unsafe tarball entry (not under package/): $entry" >&2
      exit 1
      ;;
  esac
done || exit 1
# The while loop runs in a subshell (piped), so a variable set inside it would
# not survive. Re-check for at least one package/ entry in the parent shell.
case "$entries" in
  *package/*) ;;
  *)
    echo "agentplan: tarball listing contained no package/ entries. Aborting." >&2
    exit 1
    ;;
esac

# Also reject by entry TYPE: a symlink/hardlink/device/fifo entry passes the
# name checks above (e.g. "package/link -> /outside") yet would let a later
# "package/link/file" entry write outside the extraction dir. The verbose
# listing leads each line with the symbolic mode; its first character is the
# type. Accept only "-" (regular file) and "d" (directory). bsdtar (macOS) and
# GNU tar (Linux) both print the mode first, so the leading char is portable.
verbose_entries="$(tar -tvf "$tgz")"
printf '%s\n' "$verbose_entries" | while IFS= read -r line; do
  [ -z "$line" ] && continue
  # Strip leading whitespace, then take the first character of the mode string.
  trimmed="${line#"${line%%[![:space:]]*}"}"
  type_char="$(printf '%s' "$trimmed" | cut -c1)"
  case "$type_char" in
    -|d) : ;;
    *)
      echo "agentplan: refusing to extract unsafe tarball entry (non-regular, non-directory entry): $trimmed" >&2
      exit 1
      ;;
  esac
done || exit 1

# Extract the npm tarball. Its contents live under a top-level "package/" dir.
mkdir "$work/pkg"
tar -xzf "$tgz" -C "$work/pkg"
pkg="$work/pkg/package"

# Hand off to the just-downloaded CLI. Forward "$@" so flags passed via
# `sh -s -- ...` reach install-self. Do not exec, so the trap cleans up the
# temp dir after install-self returns. The installed runtime entry is the
# compiled dist/cli.mjs (Node cannot type-strip .ts under node_modules).
node "$pkg/dist/cli.mjs" \
  install-self \
  --from "$pkg" \
  --manifest "$manifest" \
  "$@"
