import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

for (const pool of ['threads', 'processes']) {
  for (const extension of ['cjs', 'cts', 'js']) {
    intent(`CommonJS ${extension} entry can require the public ESM API (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), extension === 'js' ? '{"type":"commonjs"}' : '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.mts'), `export default { include: ['**/*.intent.${extension}'] }`)
      writeFileSync(join(dir, `entry.intent.${extension}`), `const { intent, expect, feature } = require('intended')
feature('CommonJS', () => {
  intent('uses public assertions', () => expect({ value: 42 }).toEqual({ value: 42 }))
})`)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(event => event.type === 'run:error')).toEqual([])
      expect(result.code).toBe(0)
      expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
    })
  }

  for (const extension of ['js', 'ts']) {
    intent(`untyped ${extension} entry supports top-level await without running twice (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{}')
      writeFileSync(join(dir, `entry.intent.${extension}`), `import { intent, expect } from 'intended'
globalThis.entryLoads = (globalThis.entryLoads ?? 0) + 1
await Promise.resolve()
intent('evaluated once', () => expect(globalThis.entryLoads).toBe(1))`)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.events.filter(event => event.type === 'run:error')).toEqual([])
      expect(result.code).toBe(0)
      expect(result.events.at(-1)).toMatchObject({ passed: 1, failed: 0 })
    })
  }

  for (const extension of ['cjs', 'js']) {
    intent(`a CommonJS ${extension} entry requiring asynchronous ESM fails without running twice (${pool})`, async (_, t) => {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{}')
      writeFileSync(join(dir, 'intended.config.mts'), `export default { include: ['**/*.intent.${extension}'] }`)
      writeFileSync(join(dir, 'async.mjs'), 'await Promise.resolve()\n')
      writeFileSync(join(dir, `entry.intent.${extension}`), `#!/usr/bin/env node
require('node:fs').appendFileSync('loads.txt', 'once\\n')
require('./async.mjs')`)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.code).toBe(1)
      expect(result.events.find(event => event.type === 'run:error')).toMatchObject({ message: expect.stringContaining('top-level await') })
      expect(readFileSync(join(dir, 'loads.txt'), 'utf8')).toBe('once\n')
    })
  }
}
