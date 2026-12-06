// The trait table and single resolution pass behind every custom-agent
// renderer. Canonical trait semantics live here; each harness declares one
// binding per trait in the agent registry. The resolver interprets those
// bindings without harness-specific branches, then the Markdown and TOML
// serializers emit the resolved fields.

import type {
  HarnessSurfaceRow,
  CustomAgentsSurface,
  ResolvedField,
  ResolvedFrontmatter,
} from '../../agents/contract.ts'
import type {
  CustomAgentField,
  CustomAgentTraitBinding,
} from '../trait-bindings.ts'
import { notice as diagNotice } from '../../diagnostics.ts'
import type { Diagnostic } from '../../diagnostics.ts'
import type { CanonicalAgent } from '../parse.ts'

type TraitValue = string | boolean | undefined

type BindingTranslation =
  | { kind: 'express'; fields: ResolvedField[] }
  | { kind: 'afford'; command: string }
  | { kind: 'drop' }
  | { kind: 'unsupported' }

function primaryInvocationCommand(command: string, agentName: string): string {
  const quotedName = /^[A-Za-z0-9_./-]+$/.test(agentName)
    ? agentName
    : `'${agentName.replaceAll("'", "'\\''")}'`

  return command.replaceAll('<name>', quotedName)
}

/**
 * Canonical semantics for one portable agent trait. Harness representation is
 * deliberately absent: it comes from `surface.traits[field]`.
 */
type Trait = {
  field: CustomAgentField
  whenUnexpressible: 'drop' | 'skip'
  read: (agent: CanonicalAgent) => TraitValue
  isActive: (value: TraitValue) => boolean
  escapeCanonical: boolean
  affordDiagnostic?: (
    agent: CanonicalAgent,
    row: HarnessSurfaceRow<CustomAgentsSurface>,
    command: string,
  ) => Diagnostic
  dropDiagnostic?: (
    agent: CanonicalAgent,
    row: HarnessSurfaceRow<CustomAgentsSurface>,
  ) => Diagnostic
}

/**
 * Resolves one registry binding. Direct fields emit a present canonical value;
 * activeFields and invocation run only for an active trait; mappedField maps a
 * present canonical enum; filename expresses identity without frontmatter.
 */
function translateBinding(
  value: TraitValue,
  active: boolean,
  binding: CustomAgentTraitBinding,
  escapeCanonical: boolean,
): BindingTranslation {
  // eslint-disable-next-line default-case -- The return type requires every binding kind to be handled.
  switch (binding.kind) {
    case 'field':
      if (value === undefined) return { kind: 'drop' }
      return {
        kind: 'express',
        fields: [
          {
            kind: 'scalar',
            key: binding.key,
            value: `${value}`,
            escape: escapeCanonical,
          },
        ],
      }

    case 'filename':
      return { kind: 'express', fields: [] }

    case 'activeFields':
      if (!active) return { kind: 'drop' }
      return {
        kind: 'express',
        fields: binding.fields.map((field) => {
          if (field.kind === 'scalar') {
            return {
              kind: 'scalar' as const,
              key: field.key,
              value: field.value,
              escape: false,
            }
          }

          return {
            kind: 'map' as const,
            key: field.key,
            entries: Object.entries(field.entries).map(([key, entryValue]) => ({
              key,
              value: entryValue,
            })),
          }
        }),
      }

    case 'mappedField': {
      if (value === undefined) return { kind: 'drop' }
      const mapKey = `${value}`
      if (!Object.hasOwn(binding.values, mapKey)) {
        throw new Error(
          `custom-agent mapped field "${binding.key}" has no value for "${mapKey}"`,
        )
      }
      return {
        kind: 'express',
        fields: [
          {
            kind: 'scalar',
            key: binding.key,
            value: binding.values[mapKey],
            escape: false,
          },
        ],
      }
    }

    case 'invocation':
      return active
        ? { kind: 'afford', command: binding.command }
        : { kind: 'drop' }

    case 'unsupported':
      return { kind: 'unsupported' }
  }
}

/**
 * Canonical trait order is also field order. It preserves the shipped byte
 * layout without a second slot system: identity and description first,
 * launch metadata next, capability restrictions last.
 */
const TRAITS: Trait[] = [
  {
    field: 'name',
    whenUnexpressible: 'drop',
    read: (agent) => agent.name,
    isActive: () => true,
    escapeCanonical: true,
  },
  {
    field: 'description',
    whenUnexpressible: 'drop',
    read: (agent) => agent.description,
    isActive: () => true,
    escapeCanonical: true,
  },
  {
    field: 'launchable',
    whenUnexpressible: 'drop',
    read: (agent) => agent.launchable ?? false,
    isActive: (value) => value === true,
    escapeCanonical: false,
    affordDiagnostic: (agent, row, commandTemplate) => {
      const command = primaryInvocationCommand(commandTemplate, agent.name)
      const harnessId = row.harness.id
      return diagNotice(
        'custom-agent-launchable-afford',
        `Agent "${agent.name}" is launchable; ${harnessId} starts a session with it via "${command}", not a frontmatter field`,
        {
          source: agent.sourcePath,
          detail:
            `${harnessId} has no frontmatter field for this, so none is written. ` +
            `Start a session with the agent as its main agent with "${command}".`,
        },
      )
    },
    dropDiagnostic: (agent, row) => {
      const harnessId = row.harness.id
      return diagNotice(
        'custom-agent-launchable-dropped',
        `Agent "${agent.name}" is launchable, but ${harnessId} cannot start a session with a custom agent; written for delegation only`,
        {
          source: agent.sourcePath,
          detail:
            `${harnessId} only delegates to custom agents, so launchable: true has no effect there. ` +
            'The agent is still emitted as a delegate subagent.',
        },
      )
    },
  },
  {
    field: 'readonly',
    whenUnexpressible: 'skip',
    read: (agent) => agent.readonly,
    isActive: (value) => value === true,
    escapeCanonical: false,
  },
]

/** The capability-restricting traits this agent actively sets. */
function activeRestrictingFields(agent: CanonicalAgent): CustomAgentField[] {
  return TRAITS.filter(
    (trait) =>
      trait.whenUnexpressible === 'skip' && trait.isActive(trait.read(agent)),
  ).map((trait) => trait.field)
}

/** The outcome of resolution: a renderable result, or a skip with a reason. */
type ResolveOutcome = ResolvedFrontmatter | { kind: 'skip'; reason: string }

function unexpressibleSkipReason(
  agent: CanonicalAgent,
  row: HarnessSurfaceRow<CustomAgentsSurface>,
  field: CustomAgentField,
): string {
  return (
    `${row.harness.id} cannot express the capability-restricting field "${field}" ` +
    `that agent "${agent.name}" sets; skipped to avoid emitting a more-capable agent`
  )
}

/**
 * Resolves every canonical trait against its surface binding. Unsupported
 * active restrictions skip; unsupported active advisory traits drop with their
 * trait-owned diagnostic. Serializers receive only ordered fields and body.
 */
function resolveFrontmatter(
  agent: CanonicalAgent,
  row: HarnessSurfaceRow<CustomAgentsSurface>,
): ResolveOutcome {
  const { surface } = row
  const fields: ResolvedField[] = []
  const fieldKeys = new Set<string>()
  const diagnostics: Diagnostic[] = []

  for (const trait of TRAITS) {
    const value = trait.read(agent)
    const active = trait.isActive(value)
    const binding: CustomAgentTraitBinding = surface.traits[trait.field]
    const translation = translateBinding(
      value,
      active,
      binding,
      trait.escapeCanonical,
    )

    if (translation.kind === 'express') {
      for (const field of translation.fields) {
        if (fieldKeys.has(field.key)) {
          throw new Error(
            `surface "${surface.surfaceId}" emits duplicate custom-agent field "${field.key}"`,
          )
        }
        fieldKeys.add(field.key)
        fields.push(field)
      }
      continue
    }

    if (translation.kind === 'afford') {
      if (!trait.affordDiagnostic) {
        throw new Error(
          `trait "${trait.field}" cannot use an invocation binding`,
        )
      }
      diagnostics.push(trait.affordDiagnostic(agent, row, translation.command))
      continue
    }

    if (translation.kind === 'drop' || !active) continue

    if (trait.whenUnexpressible === 'skip') {
      return {
        kind: 'skip',
        reason: unexpressibleSkipReason(agent, row, trait.field),
      }
    }

    if (trait.dropDiagnostic) {
      diagnostics.push(trait.dropDiagnostic(agent, row))
    }
  }

  return {
    kind: 'resolved',
    fields,
    body: agent.body.trim(),
    diagnostics,
  }
}

export { activeRestrictingFields, resolveFrontmatter, TRAITS }
export type { ResolveOutcome, Trait }
