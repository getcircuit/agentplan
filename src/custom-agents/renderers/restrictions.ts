// The value-aware restriction predicate, shared by the render resolution pass
// and the cross-read reader-conflict check (runtime-artifacts.ts). A field is
// listed in CAPABILITY_RESTRICTING_FIELDS when it CAN narrow capability, but
// each is only restrictive at certain values; this maps each restricting field
// to the value test that decides whether the agent actively narrows capability.
// Kept out of the serializer so the reader-conflict check does not depend on the
// markdown renderer.

import { CAPABILITY_RESTRICTING_FIELDS } from '../../agents/index.ts'
import type { CustomAgentField } from '../../agents/index.ts'
import type { CanonicalAgent } from '../parse.ts'

/**
 * Whether a restricting field is set to a VALUE that actually narrows
 * capability. Presence is not enough: `readonly: false` is the permissive
 * default and restricts nothing. Only when this returns true does a surface that
 * cannot express the field force a skip (renderer) or a reader-conflict error
 * (planner). Keyed only over CAPABILITY_RESTRICTING_FIELDS; a field that never
 * restricts (name, description) is not a key here.
 */
const RESTRICTING_FIELD_ACTIVE: Record<
  (typeof CAPABILITY_RESTRICTING_FIELDS)[number],
  (agent: CanonicalAgent) => boolean
> = {
  readonly: (agent) => agent.readonly === true,
}

/** The restricting fields an agent actively sets (value-aware, not presence). */
function activeRestrictingFields(agent: CanonicalAgent): CustomAgentField[] {
  return CAPABILITY_RESTRICTING_FIELDS.filter((field) =>
    RESTRICTING_FIELD_ACTIVE[field](agent),
  )
}

export { activeRestrictingFields, RESTRICTING_FIELD_ACTIVE }
