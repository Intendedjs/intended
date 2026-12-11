import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { intent, expect, step } from 'intended'
import { CLI, tempProject } from '../../intended/test/helpers.ts'

const MCP_PACKAGE = fileURLToPath(new URL('..', import.meta.url))

type ToolResult = { content: Array<{ type: string; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }

/** An MCP client connected to `intended mcp` in a copy of the basic fixture. */
const anAgentSession = step('an MCP client connected to `intended mcp`', async (_, t) => {
  const dir = tempProject(t, 'basic')
  mkdirSync(join(dir, 'node_modules/@intendedjs'), { recursive: true })
  symlinkSync(MCP_PACKAGE, join(dir, 'node_modules/@intendedjs/mcp'), process.platform === 'win32' ? 'junction' : 'dir')
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], cwd: dir, env: { ...process.env, CI: '' } as Record<string, string>, stderr: 'ignore' }))
  t.cleanup(() => client.close())
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult
  return { dir, client, call }
})

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join('')

intent('an agent can list, run, diagnose, fix and rerun using only MCP tools', { timeout: 60_000 })
  .given(anAgentSession)
  .when('listing tools', async ({ client }) => ({ tools: (await client.listTools()).tools.map((x) => x.name).sort() }))
  .and('listing intents', async ({ call }) => ({ listed: JSON.parse(textOf(await call('list_intents'))) as { count: number; intents: Array<{ id: string; steps: string[] }> } }))
  .and('running everything', async ({ call }) => ({ ran: await call('run_intents') }))
  .and('getting the failure', async ({ call }) => ({
    failure: JSON.parse(textOf(await call('get_failure', { id: 'account.intent.ts::withdrawing cash' }))) as Record<string, unknown>,
  }))
  .and('fixing the bug the diagnosis points at', ({ dir }) => {
    const file = join(dir, 'account.intent.ts')
    writeFileSync(file, readFileSync(file, 'utf8').replace('receipts: string[] = []', "receipts: string[] = ['r1']"))
  })
  .and('rerunning failures', async ({ call }) => ({ rerun: await call('rerun_failed') }))
  .then('all six tools are offered', ({ tools }) => expect(tools).toEqual(['get_coverage', 'get_failure', 'get_spec', 'list_intents', 'rerun_failed', 'run_intents']))
  .and('list_intents returns IDs and steps without running', ({ listed }) => {
    expect(listed.count).toBe(7)
    expect(listed.intents[0]).toEqual({
      id: 'account.intent.ts::withdrawing cash',
      tags: [],
      mode: 'run',
      loc: 'account.intent.ts:15:1',
      steps: ['given an account with $100', 'when the user withdraws $30', 'then the balance is $70', 'and a receipt is issued'],
    })
  })
  .and('run_intents gives a compact report and structured counts', ({ ran }) => {
    expect(textOf(ran)).toContain('✗ and a receipt is issued')
    expect(textOf(ran)).toContain('Use get_failure')
    expect(ran.structuredContent).toMatchObject({ exitCode: 1, failed: 1, passed: 4, failures: [{ id: 'account.intent.ts::withdrawing cash', status: 'failed' }] })
  })
  .and('get_failure names the failing step, error, source and context', ({ failure }) => {
    expect(failure).toMatchObject({
      status: 'failed',
      failingStep: 'and a receipt is issued',
      error: { message: 'expected length to be 1, received 0', loc: 'account.intent.ts:21:30' },
      context: { account: { $type: 'Account', balance: 70, receipts: [] } },
      output: 'receipts so far: 0\n',
      rerun: "intended run --id 'account.intent.ts::withdrawing cash'",
    })
    expect(failure.source).toContain('>   21 |     expect(account.receipts).toHaveLength(1)')
  })
  .and('rerun_failed runs only the fixed intent, and it passes', ({ rerun }) => expect(rerun.structuredContent).toMatchObject({ exitCode: 0, total: 1, passed: 1 }))

intent('get_failure explains unknown IDs, and get_spec renders the spec', { timeout: 60_000 })
  .given(anAgentSession)
  .when('asking before any run', async ({ call }) => ({ unknown: await call('get_failure', { id: 'nope' }), noRun: await call('rerun_failed') }))
  .and('asking for the spec', async ({ call }) => ({ spec: textOf(await call('get_spec', { grep: 'depositing' })) }))
  .then('unknown IDs are an error result', ({ unknown }) => {
    expect(unknown.isError).toBe(true)
    expect(textOf(unknown)).toBe('No failure recorded for "nope" in the last run.')
  })
  .and('rerun_failed says there is nothing to rerun', ({ noRun }) => expect(textOf(noRun)).toBe('No previous run. Use run_intents first.'))
  .and('the spec is filtered markdown', ({ spec }) =>
    expect(spec).toBe('# Specification\n\n## account.intent.ts\n\n- **depositing cash**\n  - given an account with $10\n  - when the user deposits $5\n  - then the balance is $15\n'),
  )

intent('an agent finds untested code with get_coverage and closes the gap', { timeout: 60_000 })
  .given(anAgentSession)
  .and('a source module with one tested and one untested function', ({ dir }) => {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/fees.ts'), 'export function fee(amount: number): number {\n  return Math.round(amount * 0.03)\n}\n\nexport function waived(plan: string): boolean {\n  if (plan === \'pro\') {\n    return true\n  }\n  return false\n}\n')
    writeFileSync(join(dir, 'fees.intent.ts'), "import { intent, expect } from 'intended'\nimport { fee } from './src/fees.ts'\n\nintent('a 3% fee', () => expect(fee(100)).toBe(3))\n")
  })
  .when('asking for coverage', async ({ call }) => ({ before: textOf(await call('get_coverage', { files: ['fees.intent.ts'] })) }))
  .and('writing the intent the report asks for', ({ dir }) =>
    writeFileSync(
      join(dir, 'waived.intent.ts'),
      "import { intent, expect } from 'intended'\nimport { waived } from './src/fees.ts'\n\nintent('pro plans pay no fee', () => expect(waived('pro')).toBe(true))\nintent('free plans pay the fee', () => expect(waived('free')).toBe(false))\n",
    ),
  )
  .and('asking again', async ({ call }) => ({ after: textOf(await call('get_coverage', { files: ['fees.intent.ts', 'waived.intent.ts'] })) }))
  .then('it names the file, the uncovered function and the lines that never ran', ({ before }) => {
    expect(before).toContain('Coverage from 1 intents: lines 44.4%, branches 50.0%, functions 50.0%.')
    expect(before).toContain('## src/fees.ts: lines 44.4%\nUncovered functions: waived (line 5)\n')
    expect(before).toContain('>     6 |   if (plan === \'pro\') {')
    expect(before).toContain('Write intents that exercise the marked lines')
  })
  .and('after the new intents everything is covered', ({ after }) => expect(after).toContain('Every line of every source file is covered.'))

intent('MCP returns metrics for passing results, failures and cached failure details')
  .given(anAgentSession)
  .and('intents that record measurements', ({ dir }) => {
    writeFileSync(join(dir, 'metrics.intent.ts'), `import { intent } from 'intended'
intent('passing measurement', (_, t) => t.metric('latency', 12))
intent('failing measurement', (_, t) => { t.metric('size', 3); throw new Error('failed') })`)
  })
  .when('running the measured intents', async ({ call }) => ({ ran: await call('run_intents', { files: ['metrics.intent.ts'] }) }))
  .and('reading the cached failure', async ({ call }) => ({ failure: JSON.parse(textOf(await call('get_failure', { id: 'metrics.intent.ts::failing measurement' }))) }))
  .then('structured output includes both measurements', ({ ran }) => expect(ran.structuredContent).toMatchObject({
    metrics: {
      'metrics.intent.ts::passing measurement': { latency: 12 },
      'metrics.intent.ts::failing measurement': { size: 3 },
    },
    failures: [{ id: 'metrics.intent.ts::failing measurement', metrics: { size: 3 } }],
  }))
  .and('failure details preserve measurements', ({ failure }) => expect(failure.metrics).toEqual({ size: 3 }))
