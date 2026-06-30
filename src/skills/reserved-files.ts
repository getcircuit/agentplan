import fs from 'node:fs'
import path from 'node:path'

import { reservedInstructionBasenames } from '../agents/index.ts'
import { warning as diagWarning } from '../diagnostics.ts'
import type { Diagnostic, DiagnosticCode } from '../diagnostics.ts'

/**
 * Filenames that AGENTS-convention harnesses auto-load as always-applied
 * instructions for every session in the tree below them (the registry-declared
 * ambient instruction basenames). A skill package that ships one of these
 * defeats on-demand skill loading: the file's full content is force-fed into
 * context whether or not the skill is ever invoked. Skills are defined by
 * SKILL.md, so a reserved instruction file inside a package is always redundant
 * and always a leak.
 *
 * Derived from the agent registry's ambient instruction surfaces, so the guard
 * has no parallel list to drift from: register a harness (or its ambient
 * instruction file) and it is covered automatically.
 */
const RESERVED_HARNESS_INSTRUCTION_FILES = reservedInstructionBasenames()

/**
 * The reserved harness instruction files present at a skill package root, in
 * sorted order for stable diagnostics. Checks the package root only: that is
 * where a monolithic doc shadows SKILL.md, and it keeps the scan O(reserved)
 * per discovered skill rather than walking the whole package tree.
 */
function reservedInstructionFilesInPackage(skillDir: string): string[] {
  return RESERVED_HARNESS_INSTRUCTION_FILES.filter((name) =>
    fs.existsSync(path.join(skillDir, name)),
  )
}

/**
 * Builds one warning per reserved instruction file a skill package ships. The
 * caller passes its surface's diagnostic `code` (generate and verify keep
 * separate code namespaces) and the package's repo-relative path; the summary,
 * detail, and fix stay identical across surfaces so the two cannot drift.
 */
function reservedInstructionFileDiagnostics({
  code,
  packagePath,
  reservedFiles,
}: {
  code: DiagnosticCode
  packagePath: string
  reservedFiles: string[]
}): Diagnostic[] {
  return reservedFiles.map((fileName) => {
    const filePath = path.posix.join(packagePath, fileName)

    return diagWarning(code, `Skill package ships ${fileName}: ${filePath}`, {
      source: filePath,
      detail:
        `Tools that auto-apply ${fileName} load it as an always-on rule for ` +
        'every session, defeating on-demand skill loading. The skill loads via ' +
        'SKILL.md, so this file is redundant.',
      fix: {
        kind: 'edit',
        path: filePath,
        instruction: `delete ${fileName}; the skill loads via SKILL.md`,
      },
    })
  })
}

export {
  RESERVED_HARNESS_INSTRUCTION_FILES,
  reservedInstructionFileDiagnostics,
  reservedInstructionFilesInPackage,
}
