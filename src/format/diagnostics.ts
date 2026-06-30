import type {
  Diagnostic,
  DiagnosticFix,
  DiagnosticSeverity,
} from '../diagnostics.ts'
import type { Style } from '../cli/tui/style.ts'
import { stderrColor } from './colors.ts'
import type { StyleTextStyle } from './colors.ts'

/**
 * Wraps a UserFacingError thrown out of the generator into a one-line bold
 * error block on stderr. The unified Diagnostic pipeline carries every
 * structured signal; this is the catch handler for hard failures that
 * never reached the diagnostic accumulator (config-parse errors, etc.).
 */
export function formatUserFacingError(message: string): string {
  const summary = message.split('\n')[0]
  const tail = message.split('\n').slice(1).join('\n')
  const head = `${stderrColor('Error:', ['bold', 'red'])} ${stderrColor(summary, 'bold')}`

  return tail ? `${head}\n${tail}` : head
}

const SEVERITY_LABEL: Record<DiagnosticSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  notice: 'Note',
}

const SEVERITY_STYLE: Record<DiagnosticSeverity, StyleTextStyle> = {
  error: ['bold', 'red'],
  warning: ['bold', 'yellow'],
  notice: 'dim',
}

/**
 * Renders one diagnostic. Severity drives label and color; structured fix
 * data drives the `Fix:` line at render time so producers never embed it in
 * the summary. Notices render dim because they are informational, not
 * actionable on their own.
 */
function formatDiagnostic(diagnostic: Diagnostic): string {
  const { code, detail, fix, severity, source, summary } = diagnostic
  const label = SEVERITY_LABEL[severity]
  const style = SEVERITY_STYLE[severity]

  if (severity === 'notice') {
    const sourceTail = source ? ` ${source}` : ''

    return stderrColor(`${label}: ${summary}${sourceTail}`, style)
  }

  const lines = [
    `${stderrColor(`${label}:`, style)} ${stderrColor(summary, 'bold')}${
      source ? ` ${stderrColor(`(${source})`, 'dim')}` : ''
    }`,
  ]

  if (detail) {
    for (const detailLine of detail.split('\n')) {
      lines.push(`  ${detailLine}`)
    }
  }

  if (fix) {
    lines.push(`  ${formatDiagnosticFix(fix)}`)
  }

  lines.push(`  ${stderrColor(`Code: ${code}`, 'dim')}`)

  return lines.join('\n')
}

function formatDiagnosticFix(fix: DiagnosticFix): string {
  const label = stderrColor('Fix:', ['bold', 'cyan'])

  if (fix.kind === 'run') {
    return `${label} ${fix.command}`
  }

  if (fix.kind === 'edit') {
    return `${label} edit ${fix.path} (${fix.instruction})`
  }

  return `${label} ${fix.text}`
}

/** Prints every diagnostic to stderr through the shared single-diagnostic renderer. */
export function emitDiagnostics(diagnostics: Diagnostic[]): void {
  for (const diagnostic of diagnostics) {
    console.error(formatDiagnostic(diagnostic))
  }
}

/** A styler shaped like the TUI facade's `style`: text plus zero or more style names. */
type Styler = (text: string, ...styles: Style[]) => string

function pluralize(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/**
 * The one-line summary footer for a diagnostic run: `✓ All checks passed` (green)
 * when nothing failed, otherwise `✗ N errors, M warnings` (red when any error,
 * yellow when only warnings). Notices are informational and never counted.
 *
 * Styling is injected so this stays in the cycle-free `format/` layer: callers
 * pass `ctx.tui.style`, mirroring how the renderers above take `stderrColor`.
 */
export function formatVerdict(
  diagnostics: Diagnostic[],
  style: Styler,
): string {
  const errors = diagnostics.filter((d) => d.severity === 'error').length
  const warnings = diagnostics.filter((d) => d.severity === 'warning').length

  if (errors === 0 && warnings === 0) {
    return style('✓ All checks passed', 'green')
  }

  const parts: string[] = []

  if (errors > 0) {
    parts.push(pluralize(errors, 'error'))
  }

  if (warnings > 0) {
    parts.push(pluralize(warnings, 'warning'))
  }

  const color: Style = errors > 0 ? 'red' : 'yellow'

  return style(`✗ ${parts.join(', ')}`, color)
}
