import fs from 'node:fs'
import path from 'node:path'

import { applyGenerateOutputs } from '../../features/agentplan/src/apply.ts'
import { type GenerateResult } from '../../features/agentplan/src/generate.ts'
import { type McpServer } from '../../features/agentplan/src/mcp/validator.ts'

type TestLocalServerOverrides = Partial<Extract<McpServer, { type: 'local' }>>

/**
 * A minimal enabled local MCP server for tests. Override only the fields a test
 * actually cares about; the defaults (enabled local `node` with no args) are
 * scaffolding so the test reads as its meaningful delta.
 */
function buildTestLocalServer(
  overrides: TestLocalServerOverrides = {},
): McpServer {
  return {
    type: 'local',
    enabled: true,
    command: 'node',
    args: [],
    ...overrides,
  }
}

function writeJson({
  data,
  filePath,
}: {
  data: unknown
  filePath: string
}): void {
  fs.mkdirSync(path.posix.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

function writeText({
  filePath,
  text,
}: {
  filePath: string
  text: string
}): void {
  fs.mkdirSync(path.posix.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, text)
}

type CreateAgentplanWorkspaceOptions = {
  /** User config content as a JSONC string. Overrides structured options. */
  userConfigText?: string
  /** User config as a data object (written as JSON). */
  userConfig?: Record<string, unknown>
  /** Base config data. If provided, written to the extends path. */
  baseConfig?: Record<string, unknown>
  /** Path for the base config relative to root (default: .acme-workspace/agentplan.base.json). */
  baseConfigPath?: string
  /** Source files to create: key is relative path, value is markdown content. */
  sourceFiles?: Record<string, string>
}

function createAgentplanWorkspace(
  options: CreateAgentplanWorkspaceOptions = {},
) {
  const rootDir = '/workspace'
  const configPath = path.posix.join(rootDir, 'agentplan.jsonc')
  const baseConfigRelPath =
    options.baseConfigPath || '.acme-workspace/agentplan.base.json'

  fs.mkdirSync(rootDir, { recursive: true })

  // Write base config if provided.
  if (options.baseConfig) {
    writeJson({
      data: options.baseConfig,
      filePath: path.posix.join(rootDir, baseConfigRelPath),
    })
  }

  // Write user config.
  if (options.userConfigText) {
    writeText({ filePath: configPath, text: options.userConfigText })
  } else if (options.userConfig) {
    writeJson({ data: options.userConfig, filePath: configPath })
  } else {
    writeJson({
      data: {
        $schema: './agentplan.schema.json',
        sources: { instructions: [] },
        harnesses: {},
      },
      filePath: configPath,
    })
  }

  // Write source files.
  if (options.sourceFiles) {
    for (const [relativePath, content] of Object.entries(options.sourceFiles)) {
      writeText({
        filePath: path.posix.join(rootDir, relativePath),
        text: content,
      })
    }
  }

  return { configPath, rootDir }
}

function executeGenerateResult(
  configPath: string,
  result: GenerateResult,
): void {
  if (result.dryRun) {
    return
  }
  // The engine transaction is the only writer; tests exercise the exact code
  // path the CLI uses instead of mimicking it.
  applyGenerateOutputs({ configPath, result, skillOutputs: null })
}

export {
  buildTestLocalServer,
  createAgentplanWorkspace,
  executeGenerateResult,
  writeJson,
  writeText,
}
