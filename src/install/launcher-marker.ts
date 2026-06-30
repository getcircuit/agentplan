/**
 * Stable marker embedded in every launcher the self-hosted installer writes.
 *
 * Lives in its own module so both the installer (which writes it) and the
 * ownership recognizer (which reads it) can share the exact string without a
 * circular import. Ownership checks treat a regular file at the bin path that
 * contains this marker AND references a path under the install root as a managed
 * launcher they may replace or remove. Without the marker a launcher would be
 * indistinguishable from a user's own script and would be orphaned.
 */
const LAUNCHER_MARKER = '# agentplan-managed-launcher'

export { LAUNCHER_MARKER }
