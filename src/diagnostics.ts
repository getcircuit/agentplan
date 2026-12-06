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
 * transparency; it is informational and never indicates failure.
 */
type DiagnosticSeverity = 'error' | 'warning' | 'notice'

/**
 * The closed set of stable diagnostic identifiers. Every emit site and every
 * test asserts against a member of this union, so the compiler rejects a
 * typo on either the producer or the consumer side. Grouped by the surface
 * that raises them. This is the contract `code` was always meant to be; until
 * it was a union, `code: string` let a mistyped identifier compile silently on
 * both sides.
 */
type DiagnosticCode =
  // Instruction verify: user config (verify.ts)
  | 'config-malformed-json'
  | 'config-malformed-jsonc'
  | 'config-missing-file'
  | 'config-not-loaded'
  | 'config-base-not-found'
  | 'config-base-malformed-json'
  | 'config-base-truncated-extends'
  | 'config-shape-extends'
  | 'config-shape-harness-value'
  | 'config-shape-harnesses'
  | 'config-harnesses-invalid'
  | 'config-shape-root'
  | 'config-shape-sources'
  | 'config-shape-sources-instructions'
  | 'config-shape-sources-skills'
  | 'config-shape-sources-custom-agents'
  | 'config-shape-sources-harness-files'
  | 'config-shape-sources-settings'
  | 'config-shape-skills'
  | 'config-unknown-key'
  // Instruction verify: lock (verify.ts)
  | 'lock-not-loaded'
  | 'lock-schema-version'
  | 'lock-unreadable'
  // Instruction verify: schema (verify.ts)
  | 'schema-not-loaded'
  | 'schema-shape-draft'
  | 'schema-shape-root'
  | 'schema-shape-type'
  // Instruction verify: AGENTS.md (verify.ts)
  | 'agents-md-stale'
  | 'agents-md-missing'
  | 'agents-md-not-managed'
  // Owned-artifact ledger (verify.ts)
  | 'owned-artifact-drifted'
  | 'owned-artifact-exec-drift'
  | 'owned-artifact-missing'
  | 'owned-artifact-stale'
  | 'owned-symlink-retargeted'
  // Owned-entry ledger (per-server ownership in user-owned native config files)
  | 'owned-entry-drifted'
  | 'owned-entry-location-conflict'
  | 'owned-entry-absent'
  | 'owned-entry-unreadable'
  | 'owned-entry-strategy-unresolvable'
  // MCP owned-entry write (generate-workspace.ts): the file or its server
  // container could not be updated safely, so it was left as it was.
  | 'mcp-owned-entry-write-declined'
  // Owned-entry secrets gate (doctor): a secret-looking literal in a managed
  // entry of a git-tracked user-owned config file.
  | 'mcp-owned-entry-secret-literal'
  // Harness bridges (verify.ts, harnesses.ts, generate.ts)
  | 'bridge-instruction-missing'
  | 'bridge-preserve-drifted'
  | 'bridge-user-replaced'
  | 'bridge-skills-missing'
  // Harness detection drift (verify.ts, harnesses.ts)
  | 'harness-config-path-stale'
  // MCP, fixed codes (verify.ts, generate.ts)
  | 'mcp-config-invalid'
  // Instruction generate: source resolution (generate.ts)
  | 'no-instruction-sources'
  | 'source-file-not-found'
  | 'source-not-a-file'
  // Source↔output overlap guard (source-output-guard.ts,
  // guard-materializable-sources.ts): a configured source (skills,
  // instructions, or custom agents) overlaps a materialized output path.
  | 'source-output-overlap'
  // Skill generate (generate-skills.ts)
  | 'skill-preference-duplicate-path'
  | 'skill-preference-unknown-prefix'
  | 'skill-invalid-frontmatter'
  | 'skill-reserved-instruction-file'
  | 'skill-selector-overrides-file-pin'
  // Skill verify: config + lock + schema + frontmatter + runtime
  // (verify-skills.ts)
  | 'skills-config-malformed-json'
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
  | 'skills-policy-preference-key'
  | 'skills-config-unresolved'
  | 'skills-reserved-instruction-file'
  | 'skills-runtime-proxy-unexpected-entry'
  | 'skills-runtime-missing-ledger'
  | 'skills-runtime-orphaned'
  | 'skills-runtime-preserved'
  | 'skills-source-package-unreadable'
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
  | 'custom-agent-not-generated'
  | 'custom-agent-file-unowned'
  | 'custom-agent-orphaned-record'
  | 'custom-agent-several-definitions'
  | 'custom-agent-name-filename-mismatch'
  | 'custom-agent-invalid-readonly'
  | 'custom-agent-invalid-launchable'
  | 'custom-agent-launchable-afford'
  | 'custom-agent-launchable-dropped'
  // A prior custom-agent lock record over an owned-entry surface path (a forged
  // or corrupt claim) preserved instead of whole-file removed, mirroring the
  // harness-files guard.
  // Adapter-owned MCP runtime compatibility (agents/opencode.ts, agents/claude-code.ts).
  // Emitter-agnostic codes: the harness identity already rides in each
  // diagnostic's message/source, so the code names the condition, not the harness.
  | 'mcp-remote-oauth-runtime'
  | 'mcp-opencode-disable-needs-connection'
  | 'mcp-pending-approval'
  // Codex owned-entry MCP surface (agents/codex/*).
  | 'codex-project-untrusted'
  | 'codex-secret-literal'
  // harnessFiles extends-resolution fold (harness-files-resolve.ts).
  // Structural and fold-level config errors, raised before any expansion.
  | 'harness-file-entry-shape'
  | 'harness-file-duplicate-to'
  | 'harness-file-drop-no-match'
  // harnessFiles planner (harness-files-plan.ts). Source-classification,
  // expansion, and expanded-set validation errors, raised after the fold.
  | 'harness-file-source-missing'
  | 'harness-file-source-is-dir'
  | 'harness-file-source-unreadable'
  | 'harness-file-source-empty-match'
  | 'harness-file-source-binary'
  | 'harness-file-dir-to-file'
  | 'harness-file-target-uncontained'
  | 'harness-file-target-reserved'
  | 'harness-file-target-rejected'
  | 'harness-file-expanded-collision'
  // A prior harness-file lock record over an owned-entry surface path (a forged
  // or corrupt claim) preserved instead of whole-file removed.
  // settings extends-resolution fold (settings/settings-resolve.ts).
  // Structural, target-attribution, and per-key semantic errors raised while
  // folding `sources.settings` into the effective owned `(to, key)` set.
  | 'settings-entry-shape'
  | 'settings-target-rejected'
  | 'settings-keys-required'
  | 'settings-keys-invalid'
  | 'settings-reserved-key'
  | 'settings-source-missing'
  | 'settings-source-unreadable'
  | 'settings-key-missing'
  | 'settings-duplicate-key'
  | 'settings-drop-no-match'
  // settings planner (settings/settings-plan.ts). Raised after the
  // fold, when two DECLARED `to` spellings of one config layer canonicalize to
  // the same settings file — an ambiguous ownership identity the fold cannot
  // dedupe (it keys on the exact declared `to`), mirroring the harnessFiles
  // expansion collision.
  | 'settings-target-collision'
  // settings apply (apply.ts). Raised AFTER execution when a settings
  // owned-entry operation was DECLINED at the file level (the target could not be
  // parsed, a containment guard refused it, or its layout prevented a clean
  // per-key splice — e.g. an owned object key whose sub-table is non-contiguous).
  // Zero bytes were written for that file's owned keys; without this the failure
  // would be silent. Distinct from a per-key drift decline, which is expected and
  // stays quiet.
  | 'settings-write-declined'
  // settings array-element merge (settings/settings-merge.ts). Raised
  // per DISPUTED array element the merge preserved and left to the user instead
  // of merging: a `user-squatter-collision` (the user independently wrote an
  // element equal to one we desire, never owned on disk) or an
  // `owned-element-removed` (an element we previously owned is gone, so we do not
  // re-add it). A warning, never fatal — the merge continues and every other
  // element lands.
  | 'settings-array-merge-declined'
  // settings array-element merge (settings/settings-merge.ts). Raised
  // per owned top-level key left UNTOUCHED because rewriting it would re-serialize
  // a TOML datetime (a `Date`/`TomlDate`) and lose its precision or offset.
  // agentplan retains no source literal, so a datetime is handled fail-closed:
  // the key is never rewritten and the user's value survives byte-for-byte. A
  // warning, never fatal — every other key on the file still processes.
  | 'settings-array-merge-datetime-unsupported'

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

/** Explains why agentplan left both locations of a managed name untouched. */
function ownedEntryLocationConflictDiagnostic(
  path: string,
  name: string,
): Diagnostic {
  return warning(
    'owned-entry-location-conflict',
    `MCP entry ${path} :: ${name} exists in both the old and new locations`,
    {
      source: path,
      detail: `agentplan left both definitions alone. Review mcp.${name} and mcp.servers.${name} and keep only the one you intend to use.`,
    },
  )
}

export {
  error,
  hasErrors,
  notice,
  ownedEntryLocationConflictDiagnostic,
  warning,
}
export type { Diagnostic, DiagnosticCode, DiagnosticFix, DiagnosticSeverity }
