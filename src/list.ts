import fs from 'node:fs'
import path from 'node:path'

import { siblingGeneratedPath } from './paths.ts'

type ListOptions = {
  configPath: string
  lock?: Lock | null
}

type LockSource = {
  path?: string
  origin?: string
  matchedBy?: string
}

type Lock = {
  instructions?: {
    sources?: LockSource[]
  }
  harnesses?: Record<string, { active?: boolean; reason?: string }>
}

/** Resolved instruction sources and harness status from the lock file. */
type ListResult = {
  sources: LockSource[]
  harnesses: Record<string, { active?: boolean; reason?: string }>
}

function readLockFile(lockFile: string): Lock | null {
  if (!fs.existsSync(lockFile)) {
    return null
  }

  try {
    return JSON.parse(fs.readFileSync(lockFile, 'utf8')) as Lock
  } catch {
    return null
  }
}

/** Reads the lock file and returns resolved instruction sources and harness status. */
function list({ configPath, lock: preloadedLock }: ListOptions): ListResult | null {
  const lockFile = siblingGeneratedPath(path.resolve(configPath), 'lock.json')

  if (preloadedLock === null) {
    return null
  }

  const lock = preloadedLock ?? readLockFile(lockFile)
  if (!lock) {
    return null
  }

  return {
    sources: lock.instructions?.sources || [],
    harnesses: lock.harnesses || {},
  }
}

export { list, type ListResult }
