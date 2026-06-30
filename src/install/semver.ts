/** Semver text accepted by agentplan release version metadata. */
const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

type ParsedSemver = {
  major: string
  minor: string
  patch: string
  prerelease: string[]
}

/** Return whether a value is a supported semver string. */
function isSemverString(value: string): boolean {
  return SEMVER_RE.test(value)
}

/** Parse a supported semver string into numeric major/minor/patch parts. */
function parseSemver(value: string): ParsedSemver | null {
  const match = value.match(SEMVER_RE)

  if (!match) return null
  return {
    major: match[1],
    minor: match[2],
    patch: match[3],
    prerelease: match[4]?.split('.') ?? [],
  }
}

function compareNumericIdentifier(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length
  if (a === b) return 0
  return a < b ? -1 : 1
}

function comparePrereleaseIdentifier(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)

  if (aNumeric && bNumeric) return compareNumericIdentifier(a, b)
  if (aNumeric) return -1
  if (bNumeric) return 1
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** Compare supported semver strings, returning null when either value is invalid. */
function compareSemver(a: string, b: string): number | null {
  const parsedA = parseSemver(a)
  const parsedB = parseSemver(b)

  if (!parsedA || !parsedB) return null

  for (const key of ['major', 'minor', 'patch'] as const) {
    const diff = compareNumericIdentifier(parsedA[key], parsedB[key])

    if (diff !== 0) return diff
  }

  if (parsedA.prerelease.length === 0 && parsedB.prerelease.length > 0) return 1
  if (parsedA.prerelease.length > 0 && parsedB.prerelease.length === 0) {
    return -1
  }

  const length = Math.max(parsedA.prerelease.length, parsedB.prerelease.length)

  for (let index = 0; index < length; index++) {
    const aPart = parsedA.prerelease[index]
    const bPart = parsedB.prerelease[index]

    if (aPart == null) return -1
    if (bPart == null) return 1
    const diff = comparePrereleaseIdentifier(aPart, bPart)

    if (diff !== 0) return diff
  }

  return 0
}

export { compareSemver, isSemverString, parseSemver }
