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
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh -s -- --bin-dir ~/bin
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh -s -- --version 2.0.0
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh -s -- --no-modify-path
#
# Pin a version with `--version <v>` (passed after `sh -s --`) or the
# AGENTPLAN_VERSION env var on the `sh` that runs this script. NOTE: setting
# AGENTPLAN_VERSION on the LEFT of the pipe (the `curl` process) does NOT reach
# this script. Use one of:
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | sh -s -- --version 2.0.0
#   curl -fsSL https://github.com/getcircuit/agentplan/releases/latest/download/install.sh | AGENTPLAN_VERSION=2.0.0 sh
#
# Downloads are anonymous: the release must be public.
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
        echo "agentplan: --version requires a value, e.g. --version 2.0.0" >&2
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

# Prereq: curl downloads the release.
if ! command -v curl >/dev/null 2>&1; then
  echo "agentplan: curl is required but was not found on PATH." >&2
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

# Work in a temp directory; clean it up on any exit (do not exec, so the trap runs).
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT INT TERM

# Resolve the target tag and version. Precedence: --version, then
# AGENTPLAN_VERSION, then the latest release. --version/AGENTPLAN_VERSION take
# a bare version (e.g. "2.0.0"); bumpy's release tags are "agentplan@<version>"
# (see .bumpy/_config.json), so a pinned version is prefixed to build the tag.
# A stray leading "v" on the pinned input (e.g. --version v2.0.0) is stripped
# first so the tag is never "agentplan@v2.0.0".
if [ -n "$pinned_version" ]; then
  tag="agentplan@${pinned_version#v}"
elif [ -n "${AGENTPLAN_VERSION:-}" ]; then
  tag="agentplan@${AGENTPLAN_VERSION#v}"
else
  # The REST API names the latest published release; drafts and prereleases
  # never count as latest.
  if ! curl -fsSL -H "Accept: application/vnd.github+json" \
    -o "$work/latest.json" "https://api.github.com/repos/$REPO/releases/latest"; then
    echo "agentplan: could not read the latest release of $REPO from GitHub." >&2
    exit 1
  fi
  tag="$(node -e 'const r=require(process.argv[1]);process.stdout.write(typeof r.tag_name==="string"?r.tag_name:"")' "$work/latest.json")"
  if [ -z "$tag" ]; then
    echo "agentplan: the latest release of $REPO has no tag name. Aborting." >&2
    exit 1
  fi
fi
# Strip the "agentplan@" tag prefix to recover the bare version used in asset
# names and manifest checks. Tolerate a tag that somehow lacks the prefix
# (e.g. an old pre-bumpy tag) by leaving it untouched instead of corrupting it.
case "$tag" in
  agentplan@*) version="${tag#agentplan@}" ;;
  *) version="$tag" ;;
esac

# Download the CLI tarball, its checksum sidecar, and the release manifest from
# the release's public download URLs. The "@" in the tag is percent-encoded in
# the URL path.
tag_path="$(printf '%s' "$tag" | sed 's/@/%40/g')"
for asset in "agentplan-$version.tgz" "agentplan-$version.tgz.sha256" "agentplan-$version.release.json"; do
  if ! curl -fsSL -o "$work/$asset" \
    "https://github.com/$REPO/releases/download/$tag_path/$asset"; then
    echo "agentplan: could not download $asset from release $tag of $REPO." >&2
    exit 1
  fi
done

# Check that the download matches the hashes the release publishes: the locally
# computed hash must equal both the manifest's cli.sha256 and the .sha256
# sidecar. This catches a corrupt download or an inconsistent release (e.g. a
# tarball replaced without updating the manifest). It does not protect against
# a compromised release, because all three files come from the same release.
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
