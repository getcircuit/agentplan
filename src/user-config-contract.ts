/** Allowed top-level user config keys; shared by generation and validation. */
const userConfigAllowedKeys = [
  '$schema',
  'extends',
  'sources',
  'skills',
  'harnesses',
] as const

/** Editor-facing schema path written into root `agentplan.jsonc`. */
const userConfigSchemaPath = './agentplan.schema.json'

/** Explicit string states keep config readable and avoid boolean ambiguity. */
const skillPreferenceValues = ['disabled', 'enabled'] as const

/**
 * Regex source for skill preference object keys. Stored as a string so
 * generated JSON Schema and runtime validation use the exact same contract.
 */
const skillPreferenceKeyPatternSource =
  '^(\\*|\\*:\\*|skillset:[a-z0-9-]+|source:[^\\s]+|[^\\s:]+:[^\\s:]+|[a-z0-9][a-z0-9-]*(\\*)?)$'

export {
  skillPreferenceKeyPatternSource,
  skillPreferenceValues,
  userConfigAllowedKeys,
  userConfigSchemaPath,
}
