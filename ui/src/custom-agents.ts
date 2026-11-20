// Small pure helpers for the custom-agents components. The per-harness status the
// engine planner decides maps onto exactly one Badge role and one short label, so
// the row chips read in the same status language as every other pane. The text
// carries the within-axis distinction; the role carries the weight.
import type { CustomAgentStatus } from './types'

type BadgeRole = 'quiet' | 'count' | 'warn' | 'danger' | 'new' | 'willRemove'

// The role and short label for one harness status. `written` is a settled neutral
// count (a real file exists); a capability skip and not-detected are soft issues
// (amber); a reader conflict is a hard failure (the only red); `disabled` is a
// quiet neutral fact (the harness is simply off). A longer `title` explains each.
export function statusBadge(status: CustomAgentStatus): {
  role: BadgeRole
  label: string
  title: string
} {
  // The explicit return type makes additions to the union a type error here.
  // oxlint-disable-next-line default-case
  switch (status) {
    case 'written':
      return {
        role: 'count',
        label: 'written',
        title: 'A rendered agent file is materialized for this harness.',
      }
    case 'skipped-capability':
      return {
        role: 'warn',
        label: 'skipped',
        title:
          'This harness cannot express a capability-restricting field the agent sets, so its file was not written.',
      }
    case 'reader-conflict':
      return {
        role: 'danger',
        label: 'conflict',
        title:
          'Writing the agent into this harness dir would expose it to a cross-reading harness that cannot express a restriction it sets.',
      }
    case 'not-detected':
      return {
        role: 'warn',
        label: 'not detected',
        title:
          'This harness is enabled but its subagent extension was not detected on this host.',
      }
    case 'disabled':
      return {
        role: 'quiet',
        label: 'disabled',
        title: 'This harness target is not enabled, so no agent file is written for it.',
      }
  }
}
