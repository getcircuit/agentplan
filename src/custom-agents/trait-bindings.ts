/** The portable fields the custom-agent manifest accepts. */
type CustomAgentField = 'name' | 'description' | 'readonly' | 'launchable'

type CustomAgentFieldBinding = { kind: 'field'; key: string }
type CustomAgentFilenameBinding = { kind: 'filename' }
type CustomAgentUnsupportedBinding = { kind: 'unsupported' }

type CustomAgentLiteralField =
  | { kind: 'scalar'; key: string; value: string }
  | { kind: 'map'; key: string; entries: Record<string, string> }

type CustomAgentActiveFieldsBinding = {
  kind: 'activeFields'
  fields: CustomAgentLiteralField[]
}

type CustomAgentMappedFieldBinding = {
  kind: 'mappedField'
  key: string
  values: Record<string, string>
}

type CustomAgentInvocationBinding = {
  kind: 'invocation'
  command: string
}

type CustomAgentTraitBinding =
  | CustomAgentFieldBinding
  | CustomAgentFilenameBinding
  | CustomAgentActiveFieldsBinding
  | CustomAgentMappedFieldBinding
  | CustomAgentInvocationBinding
  | CustomAgentUnsupportedBinding

/**
 * A total harness binding for the shipped portable traits. Per-key unions keep
 * invalid adapter declarations out: description cannot use filename identity,
 * readonly cannot invoke a command, and launchable cannot mirror a source field.
 */
type CustomAgentTraitBindings = {
  name: CustomAgentFieldBinding | CustomAgentFilenameBinding
  description: CustomAgentFieldBinding
  readonly:
    | CustomAgentFieldBinding
    | CustomAgentActiveFieldsBinding
    | CustomAgentUnsupportedBinding
  launchable:
    | CustomAgentMappedFieldBinding
    | CustomAgentInvocationBinding
    | CustomAgentUnsupportedBinding
}

/**
 * A non-core subagent implementation's installation proof. Pi is the only
 * current case; its extension is optional rather than an intrinsic harness
 * capability.
 */
type CustomAgentExtensionSignal = {
  homeEnvVar: string
  defaultHomeRelative: string
  homePaths: string[]
}

function field(key: string): CustomAgentFieldBinding {
  return { kind: 'field', key }
}

function filename(): CustomAgentFilenameBinding {
  return { kind: 'filename' }
}

function literal(key: string, value: string): CustomAgentLiteralField {
  return { kind: 'scalar', key, value }
}

function literalMap(
  key: string,
  entries: Record<string, string>,
): CustomAgentLiteralField {
  return { kind: 'map', key, entries }
}

function activeFields(
  ...fields: CustomAgentLiteralField[]
): CustomAgentActiveFieldsBinding {
  return { kind: 'activeFields', fields }
}

function mappedField(
  key: string,
  values: Record<string, string>,
): CustomAgentMappedFieldBinding {
  return { kind: 'mappedField', key, values }
}

function invocation(command: string): CustomAgentInvocationBinding {
  if (!command.includes('<name>')) {
    throw new Error('custom-agent invocation must include <name>')
  }

  return { kind: 'invocation', command }
}

function unsupported(): CustomAgentUnsupportedBinding {
  return { kind: 'unsupported' }
}

/** Whether a harness can preserve a portable field's declared semantics. */
function traitsCanExpressField(
  traits: CustomAgentTraitBindings,
  fieldName: CustomAgentField,
): boolean {
  const binding: CustomAgentTraitBinding = traits[fieldName]

  return binding.kind !== 'unsupported' && binding.kind !== 'invocation'
}

export {
  activeFields,
  field,
  filename,
  invocation,
  literal,
  literalMap,
  mappedField,
  traitsCanExpressField,
  unsupported,
}
export type {
  CustomAgentExtensionSignal,
  CustomAgentField,
  CustomAgentTraitBinding,
  CustomAgentTraitBindings,
}
