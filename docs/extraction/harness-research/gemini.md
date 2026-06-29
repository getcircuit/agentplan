# Gemini CLI (Google) config surfaces

Harness research for agentplan harness-bridge extraction. Target: Google's Gemini CLI (`google-gemini/gemini-cli`).

Every claim below is followed by its source URL and access date. Access date for all sources: 2026-06-26. Claims verified against the live source tree of `google-gemini/gemini-cli` (branch `main`) are marked "source-verified". Anything not directly confirmed is labeled "uncertain".

## 1. Instructions (GEMINI.md)

- Gemini CLI auto-loads context files named `GEMINI.md` and concatenates the contents of all found files, then sends them to the model with every prompt. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md — accessed 2026-06-26)
- The loading is hierarchical across three tiers: global at `~/.gemini/GEMINI.md` (user home); workspace tier scanning `GEMINI.md` in the configured workspace directories and their ancestor directories up to a project boundary (`.git` or home); and a just-in-time subdirectory tier scanned when tools access files or directories. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md — accessed 2026-06-26)
- The behavior is ambient: context is injected automatically on every prompt; the CLI footer shows the number of loaded context files. (https://geminicli.com/docs/cli/gemini-md/ — accessed 2026-06-26)
- Modular imports are supported inside a context file with the `@file.md` syntax (relative or absolute paths), letting a large `GEMINI.md` be split into smaller imported files. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md — accessed 2026-06-26)
- The context filename is configurable via the `context.fileName` setting in `settings.json`, which accepts a string or an array of strings (default `undefined`, i.e. `GEMINI.md`). This means Gemini CLI can be pointed at `AGENTS.md` directly. Example: `{ "context": { "fileName": ["AGENTS.md", "GEMINI.md"] } }`. (https://google-gemini.github.io/gemini-cli/docs/get-started/configuration.html — accessed 2026-06-26)
- Inspection and reload commands: `/memory show` displays the full concatenated hierarchical memory; `/memory reload` forces a re-scan of all configured locations. (https://geminicli.com/docs/cli/gemini-md/ — accessed 2026-06-26)

## 2. Skills

- Gemini CLI does not have a first-class "skills" concept analogous to Claude Code skills. No `skills/` directory, `SKILL.md` format, or `skills` setting key is documented in the official Gemini CLI docs as of the access date. (https://google-gemini.github.io/gemini-cli/docs/ — accessed 2026-06-26)
- The closest analogues Gemini CLI provides are: custom commands (TOML prompt shortcuts, see section 4), subagents (see section 4), and extensions (`gemini-extension.json` packages bundling commands, context, and MCP servers). None of these is branded or structured as "skills". (https://google-gemini.github.io/gemini-cli/docs/extensions/ — accessed 2026-06-26)
- Conclusion: no skills surface. Uncertain only in the sense that Google could add one later; none exists at the access date.

## 3. MCP servers

- MCP servers are configured in `settings.json` under a top-level `mcpServers` object. (https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md — accessed 2026-06-26)
- Config file locations (source-verified): global user file at `~/.gemini/settings.json` and project file at `<project>/.gemini/settings.json`. A system-level file also exists: `/etc/gemini-cli/settings.json` (Linux), `C:\ProgramData\gemini-cli\settings.json` (Windows), `/Library/Application Support/GeminiCli/settings.json` (macOS). Precedence is system over user over project, merged. (https://google-gemini.github.io/gemini-cli/docs/get-started/configuration.html — accessed 2026-06-26; path constant `getGlobalGeminiDir() + 'settings.json'` confirmed in `packages/core/src/config/storage.ts` https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26)
- Per-server schema keys, with exactly one transport selector required (`command` for stdio, `url` for SSE, `httpUrl` for streamable HTTP): `command`, `args` (string array), `env` (object, supports variable expansion), `cwd`, `url`, `httpUrl`, `headers` (object), `timeout` (ms), `trust` (boolean, bypass tool-call confirmations), `includeTools` (allowlist), `excludeTools` (blocklist), `oauth` (object), `authProviderType`, `targetAudience`, `targetServiceAccount`. (https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md — accessed 2026-06-26)
- Transports supported: Stdio, SSE, and Streamable HTTP. (https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md — accessed 2026-06-26)
- Example shape:

  ```json
  {
    "mcpServers": {
      "pythonTools": {
        "command": "python",
        "args": ["-m", "my_mcp_server"],
        "cwd": "./mcp-servers/python",
        "env": { "API_KEY": "$EXTERNAL_API_KEY" },
        "timeout": 15000,
        "trust": false
      }
    }
  }
  ```

  (https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md — accessed 2026-06-26)

- Enablement is persisted SEPARATELY from `settings.json` (source-verified, important for extraction). Runtime enable/disable state for MCP servers is stored in `~/.gemini/mcp-server-enablement.json`, a JSON map of normalized server ID to `{ "enabled": boolean }`. The filename constant `MCP_ENABLEMENT_FILENAME = 'mcp-server-enablement.json'` and its path (`Storage.getGlobalGeminiDir()` joined with that filename) are defined in `packages/cli/src/config/mcp/mcpServerEnablement.ts`. Server definitions live in `settings.json` `mcpServers`; whether a defined server is currently enabled lives in this separate file. (https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/mcp/mcpServerEnablement.ts — accessed 2026-06-26)
- The `/mcp enable <name>` and `/mcp disable <name>` slash commands toggle this persistent enablement state. Servers that are part of an extension are toggled via `gemini extensions enable/disable` instead. (https://github.com/google-gemini/gemini-cli/issues/17402 — accessed 2026-06-26)
- Session-only disable (via a `--session` flag) is tracked separately from the file-persisted state; the display state distinguishes `isSessionDisabled` from `isPersistentDisabled`. (https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/mcp/mcpServerEnablement.ts — accessed 2026-06-26)
- Related sidecar files in `~/.gemini/`: MCP OAuth tokens at `~/.gemini/mcp-oauth-tokens.json` (source-verified in `storage.ts`). (https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26)
- Extensions can also declare MCP servers in `gemini-extension.json` under an `mcpServers` map; those load at startup like `settings.json` servers and can be overridden by local `settings.json`. (https://google-gemini.github.io/gemini-cli/docs/extensions/ — accessed 2026-06-26)

## 4. Custom agents / subagents / commands (KEY)

Gemini CLI supports BOTH user-defined custom commands AND user-defined custom subagents, each as files on disk. This is the headline finding for extraction.

### 4a. Custom subagents (file-defined agents) — SUPPORTED

- Custom agents are defined as Markdown files with YAML frontmatter. Body of the markdown becomes the agent's system prompt. (https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26)
- File locations: project-level `.gemini/agents/*.md` (team-shared) and user-level `~/.gemini/agents/*.md` (personal). (https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26)
- Exact frontmatter fields (quoted from official docs): `name` (string, required; lowercase letters, numbers, hyphens, underscores only), `description` (string, required), `kind` (string, optional; `local` default or `remote`), `tools` (array, optional; tool names with wildcard support), `mcpServers` (object, optional; inline MCP config isolated to this agent), `model` (string, optional; defaults to inherit from session), `temperature` (number, optional; 0.0 to 2.0, default 1), `max_turns` (number, optional; default 30), `timeout_mins` (number, optional; default 10). (https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26)
- Example file shape (from official docs):

  ```markdown
  ---
  name: security-auditor
  description: Specialized in finding security vulnerabilities in code.
  kind: local
  tools:
    - read_file
    - grep_search
  model: gemini-3-flash-preview
  temperature: 0.2
  max_turns: 10
  ---

  [Agent system prompt in markdown...]
  ```

  (https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26)

- Each subagent runs in its own separate context loop with its own system prompt and an optionally restricted toolset, saving tokens in the main conversation. (https://geminicli.com/docs/core/subagents/ — accessed 2026-06-26)
- An aggregate `agents.json` path also appears in the storage layer (`packages/core/src/config/storage.ts`), suggesting an additional registry/cache file in `~/.gemini/`; exact role not documented in the public subagents doc. Labeled uncertain pending source confirmation of its contents. (https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26)

### 4b. Custom commands (slash-command prompt shortcuts) — SUPPORTED

- Custom commands are TOML files with the `.toml` extension. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26)
- File locations: user/global at `~/.gemini/commands/` and project at `<project-root>/.gemini/commands/`. Project commands override global commands of the same name. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26)
- Fields: `prompt` (string, required; the text sent to the model, single or multi-line) and `description` (string, optional; shown in `/help`, auto-generated from filename if omitted). (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26)
- Namespacing: the command name derives from the file path relative to `commands/`, with path separators converted to colons. `~/.gemini/commands/test.toml` becomes `/test`; `<project>/.gemini/commands/git/commit.toml` becomes `/git:commit`. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26)
- Argument injection inside `prompt`: `{{args}}` substitutes user input (raw outside shell blocks, shell-escaped inside `!{...}`); without `{{args}}` the arguments append after two newlines; `!{...}` executes a shell command and injects its output (requires confirmation); `@{...}` injects file or directory content. (https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26)
- `/commands reload` picks up new or changed TOML files without restarting. (https://geminicli.com/docs/cli/custom-commands/ — accessed 2026-06-26)

## 5. Detection signal (home-dir paths)

- The canonical per-user config directory is `~/.gemini/` (constant `GEMINI_DIR`, resolved to `homeDir/.gemini` in `storage.ts`). Presence of this directory is a reliable detection signal that Gemini CLI is installed for the user. (https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26)
- Files and directories that appear under `~/.gemini/` (source-verified in `storage.ts` unless noted): `settings.json`, `GEMINI.md` (global context; filename overridable), `commands/` (custom command TOMLs), `agents/` (custom subagent markdown; per subagents doc), `mcp-server-enablement.json` (MCP enablement state), `mcp-oauth-tokens.json`, `a2a-oauth-tokens.json`, `oauth_creds.json` (constant `OAUTH_FILE`), `keybindings.json`, `trustedFolders.json` (constant `TRUSTED_FOLDERS_FILENAME`), `policy_integrity.json`, and `agents.json`. (https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26; agents directory per https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26)
- Per-project signal is a `.gemini/` directory at the project root containing any of `settings.json`, `GEMINI.md`, `commands/`, or `agents/`. (https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/configuration.md — accessed 2026-06-26)

## Source list

- https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/gemini-md.md — accessed 2026-06-26
- https://geminicli.com/docs/cli/gemini-md/ — accessed 2026-06-26
- https://google-gemini.github.io/gemini-cli/docs/get-started/configuration.html — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/mcp/mcpServerEnablement.ts — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/config/storage.ts — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/blob/main/docs/core/subagents.md — accessed 2026-06-26
- https://geminicli.com/docs/core/subagents/ — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/custom-commands.md — accessed 2026-06-26
- https://geminicli.com/docs/cli/custom-commands/ — accessed 2026-06-26
- https://google-gemini.github.io/gemini-cli/docs/extensions/ — accessed 2026-06-26
- https://github.com/google-gemini/gemini-cli/issues/17402 — accessed 2026-06-26
