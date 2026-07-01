import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import {
  resolveAgentplanDataRoot,
  resolveAgentplanInstallRoot,
} from './app-paths.ts'

const HOME = '/home/agent'
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

/** Force `process.platform` for the duration of a test; restored in afterEach. */
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (platformDescriptor) {
    Object.defineProperty(process, 'platform', platformDescriptor)
  }
})

test('data root: AGENTPLAN_DATA_HOME wins over XDG and platform default', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_DATA_HOME', '/explicit/data')
  vi.stubEnv('XDG_DATA_HOME', '/xdg/data')
  setPlatform('darwin')

  expect(resolveAgentplanDataRoot()).toBe(
    path.join('/explicit/data', 'agentplan'),
  )
})

test('data root: XDG_DATA_HOME wins over the platform default', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_DATA_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '/xdg/data')
  setPlatform('linux')

  expect(resolveAgentplanDataRoot()).toBe(path.join('/xdg/data', 'agentplan'))
})

test('data root: darwin default is ~/Library/Application Support', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_DATA_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  setPlatform('darwin')

  expect(resolveAgentplanDataRoot()).toBe(
    path.join(HOME, 'Library', 'Application Support', 'agentplan'),
  )
})

test('data root: non-darwin default is ~/.local/share', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_DATA_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  setPlatform('linux')

  expect(resolveAgentplanDataRoot()).toBe(
    path.join(HOME, '.local', 'share', 'agentplan'),
  )
})

test('install root: AGENTPLAN_INSTALL_ROOT is returned verbatim', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_INSTALL_ROOT', '/explicit/install')
  setPlatform('darwin')

  expect(resolveAgentplanInstallRoot()).toBe('/explicit/install')
})

test('install root: darwin default nests under the data root', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_INSTALL_ROOT', '')
  vi.stubEnv('AGENTPLAN_DATA_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  setPlatform('darwin')

  expect(resolveAgentplanInstallRoot()).toBe(
    path.join(HOME, 'Library', 'Application Support', 'agentplan', 'install'),
  )
})

test('install root: non-darwin default nests under the data root', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_INSTALL_ROOT', '')
  vi.stubEnv('AGENTPLAN_DATA_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  setPlatform('linux')

  expect(resolveAgentplanInstallRoot()).toBe(
    path.join(HOME, '.local', 'share', 'agentplan', 'install'),
  )
})

test('install root: AGENTPLAN_DATA_HOME flows through to the install root', () => {
  vi.spyOn(os, 'homedir').mockReturnValue(HOME)
  vi.stubEnv('AGENTPLAN_INSTALL_ROOT', '')
  vi.stubEnv('AGENTPLAN_DATA_HOME', '/explicit/data')
  setPlatform('linux')

  expect(resolveAgentplanInstallRoot()).toBe(
    path.join('/explicit/data', 'agentplan', 'install'),
  )
})
