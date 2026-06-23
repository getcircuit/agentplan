<script lang="ts">
  // The MCP working column. An "Add server" button reveals an inline form
  // (name, transport, the fields that transport needs, plus secret values for a
  // brand-new server). Below it, one card per declared server. The header
  // carries the quiet transport and build badges, the enabled toggle, and the
  // provenance lock; the body is the authority spine, "Resolves to" (the
  // command/url and the secret KEYS it reads) and "On disk" (where it built).
  // Each fact appears once: transport lives only in the header badge now.
  //
  // Editing an existing server is value-blind. The form pre-fills from the
  // non-secret fields the server now exposes; secret values are never shown,
  // only their keys. Saving sends an `mcp.edit` patch carrying ONLY the fields
  // the user changed, so env/header values the UI never saw survive on disk.
  // Inherited servers are read-only and can only be suppressed.
  import { store } from './store.svelte'
  import type { McpServer, McpServerDef, McpServerEdit } from './types'
  import Accordion from './lib/Accordion.svelte'
  import Toggle from './lib/Toggle.svelte'
  import Badge from './lib/Badge.svelte'
  import Lock from './lib/Lock.svelte'
  import PaneHeader from './lib/PaneHeader.svelte'

  const config = $derived(store.config)
  const drifted = $derived(store.driftedMcpServers)

  type Transport = 'local' | 'remote'

  // The add-server draft. A new server has no pre-existing secrets, so its
  // env/header values are typed here and written whole with `mcp.set`.
  type AddDraft = {
    name: string
    transport: Transport
    command: string
    args: string
    cwd: string
    env: string
    url: string
    headers: string
  }

  function emptyAddDraft(): AddDraft {
    return { name: '', transport: 'local', command: '', args: '', cwd: '', env: '', url: '', headers: '' }
  }

  // One secret key row in the edit form. `isNew` marks a key added this session
  // (its value is set); for an existing key, `removed` deletes it and `changing`
  // reveals an input to overwrite its (never-shown) value.
  type SecretRow = {
    key: string
    isNew: boolean
    removed: boolean
    changing: boolean
    value: string
  }

  // The edit draft for one existing server. `orig*` snapshots the pre-filled
  // value so we can send only what actually changed.
  type EditDraft = {
    transport: Transport
    command: string
    args: string
    cwd: string
    url: string
    origCommand: string
    origArgs: string
    origCwd: string
    origUrl: string
    secrets: SecretRow[]
    newKey: string
    newValue: string
  }

  function parseArgs(text: string): string[] {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }

  // Parses `KEY=value` lines into a record; blank lines and lines without `=`
  // are skipped. Used only for the add-server form (new secrets).
  function parseRecord(text: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const eq = trimmed.indexOf('=')
      if (eq === -1) continue
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
    }
    return out
  }

  function buildAddServer(draft: AddDraft): McpServerDef {
    if (draft.transport === 'remote') {
      const headers = parseRecord(draft.headers)
      return {
        enabled: true,
        type: 'remote',
        url: draft.url.trim() || undefined,
        ...(Object.keys(headers).length ? { headers } : {}),
      }
    }
    const env = parseRecord(draft.env)
    return {
      enabled: true,
      type: 'local',
      command: draft.command.trim() || undefined,
      args: parseArgs(draft.args),
      ...(Object.keys(env).length ? { env } : {}),
    }
  }

  // Add-server form state.
  let adding = $state(false)
  let addDraft = $state<AddDraft>(emptyAddDraft())

  function submitAdd() {
    const name = addDraft.name.trim()
    if (!name) return
    store.setMcpServer(name, buildAddServer(addDraft))
    addDraft = emptyAddDraft()
    adding = false
  }

  // Per-card edit drafts, keyed by server name. Seeded from the server's
  // non-secret fields the moment the card enters edit mode.
  let editDrafts = $state<Record<string, EditDraft>>({})

  function startEdit(server: McpServer) {
    const transport: Transport = server.type === 'remote' ? 'remote' : 'local'
    const command = server.command ?? ''
    const args = (server.args ?? []).join('\n')
    const cwd = server.cwd ?? ''
    const url = server.url ?? ''
    const keys = transport === 'remote' ? server.headerKeys ?? [] : server.envKeys ?? []
    editDrafts = {
      ...editDrafts,
      [server.name]: {
        transport,
        command,
        args,
        cwd,
        url,
        origCommand: command,
        origArgs: args,
        origCwd: cwd,
        origUrl: url,
        secrets: keys.map((key) => ({ key, isNew: false, removed: false, changing: false, value: '' })),
        newKey: '',
        newValue: '',
      },
    }
  }

  function cancelEdit(name: string) {
    const { [name]: _removed, ...rest } = editDrafts
    editDrafts = rest
  }

  // Appends a typed key/value as a committed new-secret row so it persists and
  // is sent on save. Duplicate keys overwrite the existing row's intent.
  function addSecret(name: string) {
    const draft = editDrafts[name]
    if (!draft) return
    const key = draft.newKey.trim()
    if (!key) return
    const value = draft.newValue
    const existing = draft.secrets.find((row) => row.key === key)
    if (existing) {
      existing.removed = false
      existing.changing = true
      existing.value = value
    } else {
      draft.secrets = [...draft.secrets, { key, isNew: true, removed: false, changing: true, value }]
    }
    draft.newKey = ''
    draft.newValue = ''
  }

  // Builds the field-level patch from a draft, including ONLY what changed. A
  // cleared scalar becomes null; an emptied args textarea clears args. Secret
  // keys contribute only when touched: a value sets the key, removal nulls it,
  // and untouched keys are omitted so their on-disk values are preserved.
  function buildEdit(draft: EditDraft): McpServerEdit {
    const changes: McpServerEdit = {}
    const scalar = (next: string, orig: string): string | null | undefined => {
      const trimmed = next.trim()
      if (trimmed === orig.trim()) return undefined
      return trimmed === '' ? null : trimmed
    }

    if (draft.transport === 'remote') {
      const url = scalar(draft.url, draft.origUrl)
      if (url !== undefined) changes.url = url
    } else {
      const command = scalar(draft.command, draft.origCommand)
      if (command !== undefined) changes.command = command
      const cwd = scalar(draft.cwd, draft.origCwd)
      if (cwd !== undefined) changes.cwd = cwd
      if (draft.args.trim() !== draft.origArgs.trim()) {
        const parsed = parseArgs(draft.args)
        changes.args = parsed.length ? parsed : null
      }
    }

    const bag: Record<string, string | null> = {}
    for (const row of draft.secrets) {
      if (row.isNew) bag[row.key] = row.value
      else if (row.removed) bag[row.key] = null
      else if (row.changing && row.value.trim() !== '') bag[row.key] = row.value
    }
    if (Object.keys(bag).length) {
      if (draft.transport === 'remote') changes.headers = bag
      else changes.env = bag
    }

    return changes
  }

  function submitEdit(name: string) {
    const draft = editDrafts[name]
    if (!draft) return
    const changes = buildEdit(draft)
    // An edit with no changes is a no-op; just close the form.
    if (Object.keys(changes).length) store.editMcpServer(name, changes)
    cancelEdit(name)
  }

  const secretKeysOf = (server: McpServer): string[] =>
    server.type === 'remote' ? server.headerKeys ?? [] : server.envKeys ?? []
</script>

{#if config}
  <PaneHeader description="MCP servers go to all active harnesses.">
    {#snippet action()}
      <button type="button" class="primary" onclick={() => (adding = !adding)}>
        {adding ? 'Cancel' : 'Add server'}
      </button>
    {/snippet}
  </PaneHeader>

  {#if adding}
    <form class="form" onsubmit={(event) => { event.preventDefault(); submitAdd() }}>
      <label>
        <span>Name</span>
        <input type="text" bind:value={addDraft.name} placeholder="my-server" />
      </label>
      <label>
        <span>Transport</span>
        <select bind:value={addDraft.transport}>
          <option value="local">local</option>
          <option value="remote">remote</option>
        </select>
      </label>

      {#if addDraft.transport === 'local'}
        <label>
          <span>Command</span>
          <input type="text" bind:value={addDraft.command} placeholder="npx" />
        </label>
        <label>
          <span>Args (one per line)</span>
          <textarea bind:value={addDraft.args} rows="2"></textarea>
        </label>
        <label>
          <span>Working directory (optional)</span>
          <input type="text" bind:value={addDraft.cwd} placeholder="." />
        </label>
        <label>
          <span>Env (KEY=value per line)</span>
          <textarea bind:value={addDraft.env} rows="2"></textarea>
        </label>
      {:else}
        <label>
          <span>URL</span>
          <input type="text" bind:value={addDraft.url} placeholder="https://…" />
        </label>
        <label>
          <span>Headers (KEY=value per line)</span>
          <textarea bind:value={addDraft.headers} rows="2"></textarea>
        </label>
      {/if}

      <button type="submit" class="primary" disabled={!addDraft.name.trim()}>Save server</button>
    </form>
  {/if}

  {#if config.mcp.length === 0}
    <div class="placeholder">
      <p>No MCP servers declared. Add one above to expose it to every active harness.</p>
    </div>
  {:else}
    <div class="cards">
      {#each config.mcp as server (server.name)}
        {@const inherited = server.provenance === 'inherited'}
        {@const isDrifted = drifted.has(server.name)}
        {@const enabledOn = store.mcpOn(server)}
        {@const draft = editDrafts[server.name]}
        {@const keys = secretKeysOf(server)}
        <Accordion
          id={'row-mcp-' + server.name.replace(/[^a-zA-Z0-9_-]/g, '_')}
          open={store.isRowExpanded('mcp:' + server.name)}
          onToggle={() => store.toggleRow('mcp:' + server.name)}
        >
          {#snippet header()}
            <span class="server-name">{server.name}</span>
            <Badge
              role="quiet"
              title={server.type === 'remote'
                ? 'Remote transport (connects over the network)'
                : 'Local transport (runs a command on this host)'}
            >
              {server.type ?? 'unknown'}
            </Badge>
            <Badge
              role="quiet"
              title={server.materializedTargets.length
                ? 'Built into at least one active harness'
                : 'Declared but not yet built into a harness'}
            >
              {server.materializedTargets.length ? 'built' : 'not built'}
            </Badge>
            {#if !enabledOn}
              <Badge>suppressed</Badge>
            {/if}
            {#if isDrifted}
              <Badge role="danger" title="Materialized config diverged from the plan">drift</Badge>
            {/if}
          {/snippet}

          {#snippet trailing()}
            <span class="provenance-slot">
              {#if inherited}
                <Lock />
              {/if}
            </span>
            <Toggle
              on={enabledOn}
              label={`Toggle server ${server.name}`}
              disabled={inherited && !enabledOn}
              onToggle={() => store.setMcpEnabled(server.name, !enabledOn)}
            />
          {/snippet}

          <div class="detail">
            <dl class="facts">
              <dt>Resolves to</dt>
              <dd>
                {#if server.type === 'remote'}
                  <code>{server.url || 'not set'}</code>{#if server.oauth} <Badge title="Configured with OAuth">OAuth</Badge>{/if}
                {:else}
                  <code>{[server.command, ...(server.args ?? [])].filter(Boolean).join(' ') || 'not set'}</code>
                  {#if server.cwd}<span class="cwd">in <code>{server.cwd}</code></span>{/if}
                {/if}
                {#if keys.length}
                  <span class="reads">reads {server.type === 'remote' ? 'headers' : 'env'} <code>{keys.join(', ')}</code></span>
                {/if}
              </dd>

              <dt>On disk</dt>
              <dd>
                {#if server.materializedTargets.length}
                  Built into {server.materializedTargets.map((id) => store.harnessLabel(id)).join(', ')}.
                {:else}
                  <span class="muted">Not built into any active harness yet.</span>
                {/if}
              </dd>
            </dl>

            {#if isDrifted}
              <p class="drift-msg">The materialized config drifted from the plan. Regenerate to restore it.</p>
            {/if}

            {#if inherited}
              <p class="muted">Inherited from the base config. You can suppress it, but not edit or remove it.</p>
              <div class="action">
                <button
                  type="button"
                  class="secondary"
                  disabled={!enabledOn}
                  onclick={() => store.setMcpEnabled(server.name, false)}
                >
                  Suppress
                </button>
              </div>
            {:else if draft}
              <form class="form" onsubmit={(event) => { event.preventDefault(); submitEdit(server.name) }}>
                <p class="form-note">
                  Transport is <strong>{draft.transport}</strong>. To change it, remove and re-add the server.
                </p>

                {#if draft.transport === 'local'}
                  <label>
                    <span>Command</span>
                    <input type="text" bind:value={draft.command} placeholder="npx" />
                  </label>
                  <label>
                    <span>Args (one per line)</span>
                    <textarea bind:value={draft.args} rows="2"></textarea>
                  </label>
                  <label>
                    <span>Working directory</span>
                    <input type="text" bind:value={draft.cwd} placeholder="." />
                  </label>
                {:else}
                  <label>
                    <span>URL</span>
                    <input type="text" bind:value={draft.url} placeholder="https://…" />
                  </label>
                {/if}

                <fieldset class="secrets">
                  <legend>{draft.transport === 'remote' ? 'Headers' : 'Environment'}</legend>
                  {#if draft.secrets.length === 0}
                    <p class="muted small">None yet.</p>
                  {/if}
                  {#each draft.secrets as secret (secret.key)}
                    <div class="secret-row" class:removed={secret.removed}>
                      <code class="secret-key">{secret.key}</code>
                      {#if secret.isNew}
                        <Badge role="new">new</Badge>
                      {:else if secret.removed}
                        <Badge role="willRemove">will remove</Badge>
                      {:else}
                        <span class="masked">••••• (set)</span>
                      {/if}

                      {#if secret.changing || secret.isNew}
                        <input
                          class="secret-value"
                          type="text"
                          bind:value={secret.value}
                          placeholder="New value"
                          aria-label={`Value for ${secret.key}`}
                        />
                      {/if}

                      <span class="secret-actions">
                        {#if !secret.isNew && !secret.removed}
                          <button
                            type="button"
                            class="link"
                            onclick={() => (secret.changing = !secret.changing)}
                          >
                            {secret.changing ? 'Keep' : 'Change'}
                          </button>
                        {/if}
                        {#if secret.isNew}
                          <button
                            type="button"
                            class="field-delete"
                            onclick={() =>
                              (draft.secrets = draft.secrets.filter((row) => row !== secret))}
                          >
                            Discard
                          </button>
                        {:else}
                          <button
                            type="button"
                            class={secret.removed ? 'link' : 'field-delete'}
                            onclick={() => (secret.removed = !secret.removed)}
                          >
                            {secret.removed ? 'Undo' : 'Remove'}
                          </button>
                        {/if}
                      </span>
                    </div>
                  {/each}

                  <div class="add-secret">
                    <input
                      type="text"
                      bind:value={draft.newKey}
                      placeholder="KEY"
                      aria-label="New secret key"
                    />
                    <input
                      type="text"
                      bind:value={draft.newValue}
                      placeholder="value"
                      aria-label="New secret value"
                    />
                    <button
                      type="button"
                      class="secondary"
                      disabled={!draft.newKey.trim()}
                      onclick={() => addSecret(server.name)}
                    >
                      {draft.transport === 'remote' ? 'Add header' : 'Add variable'}
                    </button>
                  </div>
                </fieldset>

                <div class="action">
                  <button type="submit" class="primary">Save</button>
                  <button type="button" class="secondary" onclick={() => cancelEdit(server.name)}>
                    Cancel
                  </button>
                </div>
                <p class="muted small">
                  Only fields you change are sent. Secret values you do not touch stay exactly as they are.
                </p>
              </form>
              <div class="danger-zone">
                <button
                  type="button"
                  class="danger"
                  onclick={() => store.removeMcpServer(server.name)}
                >
                  Remove server
                </button>
              </div>
            {:else}
              <div class="action">
                <button type="button" class="secondary" onclick={() => startEdit(server)}>
                  Edit fields
                </button>
                <span class="action-spacer"></span>
                <button
                  type="button"
                  class="danger"
                  onclick={() => store.removeMcpServer(server.name)}
                >
                  Remove server
                </button>
              </div>
            {/if}
          </div>
        </Accordion>
      {/each}
    </div>
  {/if}
{/if}

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-bottom: 1rem;
    padding: 0.8rem;
    border: 1px solid var(--default-border-subdued);
    border-radius: var(--radius-md);
    background: var(--default-bg-subtle);
  }

  .form-note {
    margin: 0;
    color: var(--default-fg-muted);
    font-size: 0.86em;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    font-size: 0.86em;
  }

  label span {
    color: var(--default-fg-muted);
  }

  .secrets {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin: 0;
    padding: 0.6rem;
    border: 1px solid var(--default-border-subdued);
    border-radius: 6px;
  }

  .secrets legend {
    padding: 0 0.3rem;
    color: var(--default-fg-muted);
    font-size: 0.8em;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .secret-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .secret-row.removed .secret-key {
    text-decoration: line-through;
    color: var(--default-fg-subdued);
  }

  .secret-key {
    font-family: var(--mono);
    font-size: 0.85em;
  }

  .masked {
    color: var(--default-fg-subdued);
    font-size: 0.82em;
    letter-spacing: 0.05em;
  }

  .secret-value {
    flex: 1;
    min-width: 8rem;
  }

  .secret-actions {
    display: flex;
    gap: 0.6rem;
    margin-left: auto;
  }

  .add-secret {
    display: flex;
    gap: 0.4rem;
    margin-top: 0.2rem;
  }

  .add-secret input {
    flex: 1;
    min-width: 0;
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .server-name {
    font-weight: 500;
  }

  .detail {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  .facts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.25rem 0.8rem;
    margin: 0;
    font-size: 0.9em;
  }

  .facts dt {
    color: var(--default-fg-subdued);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.72em;
    padding-top: 0.15rem;
  }

  .facts dd {
    margin: 0;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .cwd,
  .reads {
    color: var(--default-fg-muted);
    font-size: 0.92em;
  }

  .cwd {
    margin-left: 0.3rem;
  }

  .reads {
    display: block;
    margin-top: 0.15rem;
  }

  /* A reserved provenance column so the toggle lands at the same x across cards. */
  .provenance-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 0.85rem;
    flex-shrink: 0;
  }

  .drift-msg {
    margin: 0;
    color: var(--critical-bg-emphasis);
    font-size: 0.9em;
  }

  .action {
    display: flex;
    align-items: center;
    gap: 0.7rem;
  }

  /* Pushes the entity Remove to the trailing edge of the collapsed-card row, so a
     destructive control never sits flush against the Edit fields button. */
  .action-spacer {
    flex: 1;
  }

  /* The server-level delete lives on its own, fenced off from the Save/Cancel
     footer above by a rule, so a destructive action is never adjacent to Save. */
  .danger-zone {
    display: flex;
    padding-top: 0.6rem;
    border-top: 1px solid var(--default-border-subdued);
  }

  code {
    font-family: var(--mono);
    font-size: 0.85em;
  }
</style>
