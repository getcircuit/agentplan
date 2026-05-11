import fs from 'node:fs'
import path from 'node:path'

import { type GenerateResult } from '../../features/agentplan/src/generate.ts'
import { materializeHarnesses } from '../../features/agentplan/src/harnesses.ts'
import { siblingGeneratedPath } from '../../features/agentplan/src/paths.ts'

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

function createAgentplanWorkspace(options: CreateAgentplanWorkspaceOptions = {}) {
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

  const rootDir = path.posix.dirname(path.posix.resolve(configPath))

  if (result.configCreated && result.defaultConfigContent) {
    fs.mkdirSync(path.posix.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, result.defaultConfigContent)
  }

  if (result.agentsContent !== null) {
    fs.writeFileSync(path.posix.join(rootDir, 'AGENTS.md'), result.agentsContent)
  }

  if (result.lock !== null) {
    const lockPath = siblingGeneratedPath(configPath, 'lock.json')
    fs.writeFileSync(lockPath, `${JSON.stringify(result.lock, null, 2)}\n`)
  }

  if (result.schema !== null) {
    const schemaPath = siblingGeneratedPath(configPath, 'schema.json')
    fs.writeFileSync(schemaPath, `${JSON.stringify(result.schema, null, 2)}\n`)
  }

  materializeHarnesses({
    rootDir,
    agentsContent: result.agentsContent!,
    harnesses: result.harnesses,
  })
}

export {
  createAgentplanWorkspace,
  executeGenerateResult,
  writeJson,
  writeText,
}
