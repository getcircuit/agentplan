#!/usr/bin/env node

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

import { run } from './src/cli/dispatch.ts'

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
