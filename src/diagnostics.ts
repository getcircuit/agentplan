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
 * Per-target MCP verify findings, projected by `mcp/state-projection.ts`. Kept
 * here (not in that module) so the `mcp-` family of `DiagnosticCode` can be
 * derived from it as a template type: the projection and the diagnostic code
 * space cannot drift, because adding a member here is the only way to widen
 * both. The verify layer re-namespaces each into `mcp-<code>`.
 */
type McpDoctorCode =
  | 'artifact-missing'
  | 'artifact-stale'
  | 'artifact-user-owned-preserved'
  | 'artifact-diverged'
  | 'target-unsupported-shape'

/**
 * The closed set of stable diagnostic identifiers. Every emit site and every
 * test asserts against a member of this union, so the compiler rejects a
 * typo on either the producer or the consumer side. Grouped by the surface
 * that raises them. This is the contract `code` was always meant to be; until
 * it was a union, `code: string` let a mistyped identifier compile silently on
 * both sides.
 */
type DiagnosticCode =
  // CLI-level (cli.ts)
  | 'cli-config-read-failed'
  // Instruction verify: user config (verify.ts)
  | 'config-malformed-json'
  | 'config-malformed-jsonc'
  | 'config-missing-file'
  | 'config-not-loaded'
  | 'config-base-not-found'
  | 'config-base-malformed-json'
  | 'config-base-truncated-extends'
  | 'config-shape-extends'
  | 'config-shape-gitignore'
  | 'config-shape-target-value'
  | 'config-shape-targets'
  | 'config-shape-root'
  | 'config-shape-sources'
  | 'config-shape-sources-instructions'
  | 'config-shape-sources-skills'
  | 'config-shape-sources-custom-agents'
  | 'config-unknown-key'
  // Instruction verify: lock (verify.ts)
  | 'lock-not-loaded'
  | 'lock-schema-version'
  | 'lock-shape-harnesses'
  | 'lock-shape-instructions'
  | 'lock-shape-instructions-source-entry'
  | 'lock-shape-instructions-source-origin'
  | 'lock-shape-instructions-source-path'
  | 'lock-shape-instructions-sources'
  | 'lock-shape-root'
  // Instruction verify: schema (verify.ts)
  | 'schema-not-loaded'
  | 'schema-shape-draft'
  | 'schema-shape-root'
  | 'schema-shape-type'
  // Instruction verify: AGENTS.md (verify.ts)
  | 'agents-drift'
  | 'agents-missing'
  | 'agents-not-managed'
  // Owned-artifact ledger (verify.ts)
  | 'owned-artifact-diverged'
  | 'owned-artifact-missing'
  | 'owned-artifact-stale'
  | 'owned-symlink-retargeted'
  // Owned-entry ledger (per-server ownership in user-owned native config files)
  | 'owned-entry-drifted'
  | 'owned-entry-absent'
  | 'owned-entry-unreadable'
  | 'owned-entry-strategy-unresolvable'
  // Owned-entry migration (owned-entry-migration.ts): a whole-file lock claim
  // could not be split into per-entry records because the file did not parse, so
  // migration was deferred for that surface this run.
  | 'mcp-owned-entry-migration-deferred'
  // Owned-entry secrets gate (doctor): a secret-looking literal in a managed
  // entry of a git-tracked user-owned config file.
  | 'mcp-owned-entry-secret-literal'
  // Harness bridges (verify.ts, harnesses.ts, generate.ts)
  | 'bridge-instruction-missing'
  | 'bridge-preserve-drifted'
  | 'bridge-skills-missing'
  // Harness detection drift (verify.ts, harnesses.ts)
  | 'harness-config-path-stale'
  // Managed `.gitignore` block (apply.ts, clean.ts)
  | 'gitignore-block-malformed'
  // MCP, fixed codes (verify.ts, generate.ts)
  | 'mcp-artifact-malformed'
  | 'mcp-config-invalid'
  | 'mcp-preserve-drifted'
  | 'mcp-preserve-user-owned'
  | 'mcp-stale-orphaned-artifact'
  | 'mcp-target-degraded'
  // MCP, per-target verify states, derived from McpDoctorCode (verify.ts)
  | `mcp-${McpDoctorCode}`
  // Instruction generate: source resolution (generate.ts)
  | 'no-instruction-sources'
  | 'source-file-not-found'
  | 'source-not-a-file'
  // Source↔output overlap guard (source-output-guard.ts,
  // guard-materializable-sources.ts): a configured source (skills,
  // instructions, or custom agents) overlaps a materialized output path.
  | 'source-output-overlap'
  // Skill generate (generate-skills.ts)
  | 'skill-duplicate-name'
  | 'skill-invalid-frontmatter'
  | 'skill-reserved-instruction-file'
  | 'skill-selector-overrides-file-pin'
  | 'worktree-shadow-skipped'
  // Skill verify: config + lock + schema + frontmatter + runtime
  // (verify-skills.ts)
  | 'skills-config-malformed-json'
  | 'skills-config-malformed-jsonc'
  | 'skills-config-missing'
  | 'skills-config-unknown-key'
  | 'skills-frontmatter-invalid-description'
  | 'skills-frontmatter-invalid-name'
  | 'skills-frontmatter-missing-body'
  | 'skills-frontmatter-missing-description'
  | 'skills-frontmatter-missing-name'
  | 'skills-lock-decision-enabled'
  | 'skills-lock-decision-matched-by'
  | 'skills-lock-decision-matched-by-omitted'
  | 'skills-lock-duplicate-name'
  | 'skills-lock-duplicate-source'
  | 'skills-lock-enabled-shape'
  | 'skills-lock-entry-shape'
  | 'skills-lock-invalid-name'
  | 'skills-lock-matched-by-shape'
  | 'skills-lock-materialization-mismatch'
  | 'skills-lock-materialization-shape'
  | 'skills-lock-note-shape'
  | 'skills-lock-or-schema-missing'
  | 'skills-lock-root-shape'
  | 'skills-lock-schema-version'
  | 'skills-lock-skills-shape'
  | 'skills-lock-sort-order'
  | 'skills-lock-source-missing'
  | 'skills-lock-source-name-mismatch'
  | 'skills-lock-source-path-shape'
  | 'skills-lock-source-shape'
  | 'skills-lock-source-unknown'
  | 'skills-lock-unknown-key'
  | 'skills-policy-file-empty-path'
  | 'skills-policy-file-selector'
  | 'skills-policy-file-url'
  | 'skills-policy-preference-key'
  | 'skills-policy-preference-required'
  | 'skills-policy-preference-shape'
  | 'skills-policy-preference-value'
  | 'skills-policy-shape-root'
  | 'skills-policy-sources-shape'
  | 'skills-policy-string-array-duplicate'
  | 'skills-policy-string-array-item'
  | 'skills-policy-string-array-shape'
  | 'skills-policy-user-shape'
  | 'skills-config-unresolved'
  | 'skills-reserved-instruction-file'
  | 'skills-runtime-proxy-unexpected-entry'
  | 'skills-runtime-stale'
  | 'skills-schema-draft-version'
  | 'skills-schema-missing-constraints'
  | 'skills-schema-missing-preference-autocomplete'
  | 'skills-schema-missing-skill-autocomplete'
  | 'skills-schema-missing-skills-property'
  | 'skills-schema-missing-wildcard-autocomplete'
  | 'skills-schema-properties-shape'
  | 'skills-schema-shape-root'
  | 'skills-schema-stale-autocomplete'
  | 'skills-schema-type-mismatch'
  // Custom agents generate + verify (custom-agents/*)
  | 'custom-agent-invalid-frontmatter'
  | 'custom-agent-missing-name'
  | 'custom-agent-missing-description'
  | 'custom-agent-missing-body'
  | 'custom-agent-unknown-field'
  | 'custom-agent-invalid-field-shape'
  | 'custom-agent-reader-conflict'
  | 'custom-agent-duplicate-name'
  | 'custom-agent-reserved-file'
  | 'custom-agent-capability-dropped'
  | 'custom-agent-target-skipped'
  | 'custom-agent-name-filename-mismatch'
  | 'custom-agent-invalid-readonly'
  | 'custom-agent-invalid-surface'
  | 'custom-agent-surface-afford'
  | 'custom-agent-surface-dropped'
  // Adapter-owned MCP runtime compatibility (agents/opencode.ts, agents/claude-code.ts).
  // Emitter-agnostic codes: the harness identity already rides in each
  // diagnostic's message/source, so the code names the condition, not the harness.
  | 'mcp-remote-oauth-runtime'
  | 'mcp-pending-approval'
  // Codex owned-entry MCP surface (agents/codex/*, design-04). Trust, blocked
  // top-level keys, and secret literals.
  | 'codex-project-untrusted'
  | 'codex-blocked-key'
  | 'codex-secret-literal'

/**
 * One emitted diagnostic. `code` is the stable identifier (a member of the
 * closed `DiagnosticCode` union) that tests and scripts grep against.
 * `summary` is the one-line headline. `detail` is the optional supporting
 * paragraph. `source` names the path or identifier the diagnostic is about,
 * when one applies. `fix` is the structured remedy.
 */
type Diagnostic = {
  severity: DiagnosticSeverity
  code: DiagnosticCode
  summary: string
  detail?: string
  source?: string
  fix?: DiagnosticFix
}

/**
 * Tight constructors keep emit sites readable when a function reports many
 * diagnostics. The `code` argument is constrained to `DiagnosticCode`, so a
 * mistyped or unregistered identifier fails to compile at the emit site.
 */
function error(
  code: DiagnosticCode,
  summary: string,
  rest?: Omit<Diagnostic, 'severity' | 'code' | 'summary'>,
): Diagnostic {
  return { severity: 'error', code, summary, ...rest }
}

function warning(
  code: DiagnosticCode,
  summary: string,
  rest?: Omit<Diagnostic, 'severity' | 'code' | 'summary'>,
): Diagnostic {
  return { severity: 'warning', code, summary, ...rest }
}

function notice(
  code: DiagnosticCode,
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
export type {
  Diagnostic,
  DiagnosticCode,
  DiagnosticFix,
  DiagnosticSeverity,
  McpDoctorCode,
}
