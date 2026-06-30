/**
 * Parser for the JSON report emitted by `npm pack --json`.
 *
 * npm may prefix the JSON with progress lines or ANSI escape codes; this
 * scanner skips forward to the first `[` that parses as the expected array
 * shape. Zero runtime dependencies.
 */

type NpmPackFile = {
  path: string
}

type NpmPackEntry = {
  filename: string
  files: NpmPackFile[]
}

type NpmPackReport = NpmPackEntry[]

function stripAnsi(value: string): string {
  const ansiEscape = String.fromCharCode(27)
  const pattern = new RegExp(`${ansiEscape}[[][0-?]*[ -/]*[@-~]`, 'g')

  return value.replace(pattern, '')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseNpmPackFile(value: unknown): NpmPackFile {
  if (!isRecord(value) || typeof value.path !== 'string') {
    throw new Error('npm pack file entry must have a string path')
  }

  return { path: value.path }
}

function parseNpmPackEntry(value: unknown): NpmPackEntry {
  if (!isRecord(value)) {
    throw new Error('npm pack entry must be an object')
  }

  if (typeof value.filename !== 'string' || value.filename.length === 0) {
    throw new Error('npm pack entry must have a non-empty filename string')
  }

  if (!Array.isArray(value.files)) {
    throw new Error('npm pack entry must have a files array')
  }

  return {
    filename: value.filename,
    files: value.files.map(parseNpmPackFile),
  }
}

/** Parse `npm pack --json` output robustly. Scans past ANSI/progress noise. */
export function parseNpmPackReport(output: string): NpmPackReport {
  const lines = stripAnsi(output).split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const candidate = lines.slice(index).join('\n').trim()

    if (!candidate.startsWith('[')) continue

    let parsed: unknown

    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }

    if (!Array.isArray(parsed)) continue

    // Once we have a valid JSON array, propagate parse errors rather than
    // skipping: a malformed array is a broken npm pack report, not noise.
    return parsed.map(parseNpmPackEntry)
  }

  throw new Error('npm pack did not emit a parseable JSON package report')
}
