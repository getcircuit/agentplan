// One shape for everything the CLI tells the user about. Previously, five
// peer channels (instruction-generator warnings, skill-generator warnings,
// skill-generator notices, mcp-plan warnings, verify errors+warnings) each
// invented their own string convention and the formatter regexed labels back
// out of strings (`Issue:`, `Next:`). That round-trip pretended strings had
// structure they did not. Diagnostic carries the structure as fields so the
// renderer never parses, the JSON output never loses fidelity, and a new
// channel becomes one shape, not a fifth.

/** A user-facing remedy attached to a diagnostic. */
type DiagnosticFix =
  /** A literal command the user should run. Surfaces as `Fix: <command>`. */
  | { kind: 'run'; command: string }
  /** A file the user should edit, with one-line instruction. */
  | { kind: 'edit'; path: string; instruction: string }
  /** A free-form note when no actionable verb fits. */
  | { kind: 'note'; text: string }

/**
 * Severity drives both color and label at render time. `error` is a problem
 * the run did not finish. `warning` is a problem the run worked around but
 * the user should fix. `notice` is intentional behavior surfaced once for
 * transparency (e.g. a worktree shadow was skipped); it is informational and
 * never indicates failure.
 */
type DiagnosticSeverity = 'error' | 'warning' | 'notice'

/**
 * One emitted diagnostic. `code` is the stable identifier that tests and
 * scripts grep against. `summary` is the one-line headline. `detail` is the
 * optional supporting paragraph. `source` names the path or identifier the
 * diagnostic is about, when one applies. `fix` is the structured remedy.
 */
type Diagnostic = {
  severity: DiagnosticSeverity
  code: string
  summary: string
  detail?: string
  source?: string
  fix?: DiagnosticFix
}

/**
 * Tight constructors keep emit sites readable when a function reports many
 * diagnostics. The `code` argument is the stable identifier (lowercase
 * kebab-case, e.g. `skill-invalid-frontmatter`) used by tests, scripts, and
 * the JSON output to identify a diagnostic without depending on its prose.
 */
function error(
  code: string,
  summary: string,
  rest?: Omit<Diagnostic, 'severity' | 'code' | 'summary'>,
): Diagnostic {
  return { severity: 'error', code, summary, ...rest }
}

function warning(
  code: string,
  summary: string,
  rest?: Omit<Diagnostic, 'severity' | 'code' | 'summary'>,
): Diagnostic {
  return { severity: 'warning', code, summary, ...rest }
}

function notice(
  code: string,
  summary: string,
  rest?: Omit<Diagnostic, 'severity' | 'code' | 'summary'>,
): Diagnostic {
  return { severity: 'notice', code, summary, ...rest }
}

/** True when any diagnostic in the list is an error. Drives exit codes. */
function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'error')
}

export { error, hasErrors, notice, warning }
export type { Diagnostic, DiagnosticFix, DiagnosticSeverity }
