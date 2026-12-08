import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { intent, expect, step } from 'intended'
import { CLI, cli } from '../../../packages/intended/test/helpers.ts'

const SHOP = fileURLToPath(new URL('..', import.meta.url))

/** A private copy of the shop (sharing its node_modules) so this run's cache never touches the real one. */
const aShopCopy = step('a private copy of the shop', (_, t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'intended-shop-')))
  t.cleanup(() => rmSync(dir, { recursive: true, force: true }))
  for (const f of ['src', 'e2e', 'seeded', 'package.json', 'intended.seeded.config.ts']) cpSync(join(SHOP, f), join(dir, f), { recursive: true })
  symlinkSync(join(SHOP, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  return { dir }
})

intent('an agent can diagnose the seeded failure from compact output and get_failure alone', { tags: ['e2e'], timeout: 60_000 })
  .given(aShopCopy)
  .when('running the seeded failure with the compact reporter', async ({ dir }) => ({
    run: await cli(dir, ['--config', 'intended.seeded.config.ts', '--reporter', 'compact']),
  }))
  .and('asking the MCP server for the failure', async ({ dir }, t) => {
    const client = new Client({ name: 'diagnosis-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], cwd: dir, env: { ...process.env, CI: '' } as Record<string, string>, stderr: 'ignore' }))
    t.cleanup(() => client.close())
    const result = (await client.callTool({ name: 'get_failure', arguments: { id: 'seeded/discount.intent.ts::the pro discount is shown on the cart' } })) as { content: Array<{ text: string }> }
    return { failure: JSON.parse(result.content[0]!.text) as { failingStep: string; error: { expected: string; actual: string }; artifacts: Array<{ name: string; content?: string }> } }
  })
  .then('the compact report names the failing step and the received value', ({ run }) => {
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('✗ then the discount is $5.00')
    expect(run.stdout).toContain('Received: "−$4.80"')
  })
  .and('the report lists trace, screenshot and accessibility snapshot', ({ run }) => {
    for (const name of ['aria-snapshot:', 'screenshot:', 'trace:']) expect(run.stdout).toContain(`  ${name} `)
  })
  .and('the report stays small enough for an agent', ({ run }) => expect(run.stdout.length).toBeLessThan(2_500))
  .and('get_failure returns expected and actual', ({ failure }) => {
    expect(failure.failingStep).toBe('then the discount is $5.00')
    expect(failure.error).toMatchObject({ expected: "'−$5.00'", actual: "'−$4.80'" })
  })
  .and('the accessibility snapshot is inlined, showing the real cart', ({ failure }) => {
    const aria = failure.artifacts.find((a) => a.name === 'aria-snapshot')
    expect(aria?.content).toContain('Pro discount')
    expect(aria?.content).toContain('−$4.80')
  })
