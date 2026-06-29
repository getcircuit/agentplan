<script lang="ts">
  // The Custom Agents working column, an orchestrator mirroring SkillsPane. Below
  // a full-width PaneHeader sits a MasterDetail: the LIST column holds the Sources
  // block (the declared source roots) then the resolved canonical agents, and the
  // DETAIL column shows EITHER the CustomAgentDetail for the selected agent OR the
  // CustomAgentSourceDetail for the selected source root. The two share the single
  // detail column, dispatched by the selection key: a source selection carries a
  // `source:` prefix, an agent selection is the bare agent name. Selection lives in
  // the store. v1 is read-only: nothing here edits config.
  import { store } from './store.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'
  import MasterDetail from './lib/MasterDetail.svelte'
  import CustomAgentSources from './CustomAgentSources.svelte'
  import CustomAgentRow from './CustomAgentRow.svelte'
  import CustomAgentDetail from './CustomAgentDetail.svelte'
  import CustomAgentSourceDetail from './CustomAgentSourceDetail.svelte'

  const customAgents = $derived(store.customAgents)
  const agents = $derived(customAgents?.agents ?? [])
  const sources = $derived(customAgents?.sources ?? [])

  const selectedId = $derived(store.selectedId('custom-agents'))
  // A source selection is keyed `source:<exposure>:<path>`; anything else is an
  // agent name. The exposure prefix keeps a global and a scoped root of the same
  // path distinct.
  const selectedSourceKey = $derived(
    selectedId?.startsWith('source:') ? selectedId.slice('source:'.length) : null,
  )
  const selectedSource = $derived(
    selectedSourceKey != null
      ? (sources.find(
          (source) => `${source.exposure}:${source.path}` === selectedSourceKey,
        ) ?? null)
      : null,
  )
  const selectedAgent = $derived(
    selectedSourceKey == null
      ? (agents.find((agent) => agent.name === selectedId) ?? null)
      : null,
  )
</script>

{#if customAgents}
  <PaneHeader description="Canonical agent definitions resolved from your sources, and where each one materializes per harness. Read-only: agents are edited in their source files." />

  <MasterDetail
    selected={selectedAgent != null || selectedSource != null}
    onBack={() => store.clearSelection('custom-agents')}
  >
    {#snippet list()}
      <div class="zone zone-sources">
        <CustomAgentSources {sources} />
      </div>

      <div class="zone zone-agents">
        {#if agents.length === 0}
          <div class="placeholder">
            <p>No custom agents resolved. Add a custom-agent source root with agent definition files to start.</p>
          </div>
        {:else}
          <ul class="agent-list">
            {#each agents as agent (agent.name)}
              <li>
                <CustomAgentRow
                  {agent}
                  selected={selectedId === agent.name}
                  onSelect={() => store.selectItem('custom-agents', agent.name)}
                />
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/snippet}

    {#snippet detail()}
      {#if selectedAgent}
        <CustomAgentDetail agent={selectedAgent} />
      {:else if selectedSource}
        <CustomAgentSourceDetail source={selectedSource} />
      {/if}
    {/snippet}

    {#snippet empty()}
      <p>Select an agent or source to see details.</p>
    {/snippet}
  </MasterDetail>
{/if}

<style>
  /* The list column reads as two blocks: (a) Sources, (b) the resolved agents. A
     subtle divider sets the agents zone off from the Sources above it, with equal
     room on both sides, mirroring the skills pane's zone rhythm. */
  .zone-agents {
    margin-top: var(--space-5);
    padding-top: var(--space-5);
    border-top: 1px solid var(--default-border-subdued);
  }

  .agent-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  .placeholder {
    padding: var(--space-4) var(--space-2);
    color: var(--default-fg-muted);
    font-size: var(--text-md);
  }

  .placeholder p {
    margin: 0;
  }
</style>
