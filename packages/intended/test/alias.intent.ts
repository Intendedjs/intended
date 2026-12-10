import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { runEvents, tempProject } from './helpers.ts'

const files: Record<string, string> = {
  'package.json': '{"type":"module"}',
  'intended.config.ts': "export default { alias: { '@/*': './src/*', '@/ui/*': './ui/*', '~env': './src/env.ts', '#legacy': './lib/legacy' } }",
  'src/env.ts': "export const env = 'test'\n",
  'src/db.ts': "export const load = () => 'real db'\n",
  'src/service.ts': "import { load } from '@/db'\nimport { env } from '~env'\nexport const fetchCart = () => `${load()} in ${env}`\n",
  'src/nested/index.ts': "export const nested = 'nested index'\n",
  'ui/button.ts': "export const button = 'ui button'\n",
  'lib/legacy.js': "export const legacy = 'plain js'\n",
  'alias.intent.ts': `import { intent, expect, mockImport } from 'intended'
import { fetchCart } from '@/service'
import { nested } from '@/nested'
import { button } from '@/ui/button'
import { legacy } from '#legacy'
intent('wildcard and exact aliases, without extensions', () => {
  expect([fetchCart(), nested, button, legacy]).toEqual(['real db in test', 'nested index', 'ui button', 'plain js'])
})
intent('mockImport takes aliases as entries and keys', async () => {
  const { fetchCart } = await mockImport('@/service', { '@/db': { load: () => 'mocked' }, './src/env.ts': { env: 'ci' } })
  expect(fetchCart()).toBe('mocked in ci')
})
intent('an alias whose target is missing names it', async () => {
  await expect(import('@/missing')).rejects.toThrow("Cannot find '@/missing': its alias points at")
})
`,
}

intent('alias resolves imports as tsconfig paths do', async (_, t) => {
  const dir = tempProject(t)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  const run = await runEvents(dir)
  expect(run.events.filter((e) => e.type === 'run:error')).toEqual([])
  expect(run.events.filter((e) => e.type === 'intent:end').map((e) => [(e as { title: string }).title, (e as { status: string }).status])).toEqual([
    ['wildcard and exact aliases, without extensions', 'passed'],
    ['mockImport takes aliases as entries and keys', 'passed'],
    ['an alias whose target is missing names it', 'passed'],
  ])
})
