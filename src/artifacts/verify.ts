// Disk-state verification for the unified ownership ledger: does each owned
// artifact still match its recorded proof? Staleness against current config
// is each surface's own concern; this answers only "is what we own intact".

import fs from 'node:fs'
import path from 'node:path'

import { hashText } from '../validation.ts'
import { type OwnedArtifact } from './ledger.ts'

type OwnedArtifactIssue = {
  entry: OwnedArtifact
  /**
   * missing: nothing at the path; diverged: a file whose content no longer
   * hashes to the proof (or a non-file where a file should be); retargeted: a
   * symlink pointing somewhere other than the recorded target (or a
   * non-symlink where a link should be).
   */
  state: 'missing' | 'diverged' | 'retargeted'
}

function verifyOwnedArtifactsOnDisk(
  entries: OwnedArtifact[],
  rootDir: string,
): OwnedArtifactIssue[] {
  const issues: OwnedArtifactIssue[] = []

  for (const entry of entries) {
    const absolutePath = path.join(rootDir, entry.path)

    if (entry.kind === 'file') {
      let stats
      try {
        stats = fs.lstatSync(absolutePath)
      } catch {
        issues.push({ entry, state: 'missing' })
        continue
      }
      if (!stats.isFile()) {
        issues.push({ entry, state: 'diverged' })
        continue
      }
      const content = fs.readFileSync(absolutePath, 'utf8')
      if (hashText(content) !== entry.contentHash) {
        issues.push({ entry, state: 'diverged' })
      }
      continue
    }

    let target: string
    try {
      target = fs.readlinkSync(absolutePath)
    } catch {
      issues.push({
        entry,
        state: fs.existsSync(absolutePath) ? 'retargeted' : 'missing',
      })
      continue
    }
    if (target !== entry.linkTarget) {
      issues.push({ entry, state: 'retargeted' })
    }
  }

  return issues
}

export { verifyOwnedArtifactsOnDisk }
export type { OwnedArtifactIssue }
