import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { tcEscape } from '../src/teamcity.ts'
import { aProject, cli, runEvents } from './helpers.ts'

type Message = { name: string; attrs: Record<string, string> }

const UNESCAPE: Record<string, string> = { '|': '|', "'": "'", n: '\n', r: '\r', '[': '[', ']': ']', x: '\u0085', l: '\u2028', p: '\u2029' }
const unescape = (s: string) => s.replace(/\|(.)/g, (_, c: string) => UNESCAPE[c] ?? c)

/** Reads `##teamcity[name k='v' ...]` lines; other lines are ignored. */
function parseTc(stdout: string): Message[] {
  return stdout.split('\n').flatMap((line) => {
    const m = /^##teamcity\[(\w+)(.*)\]$/.exec(line)
    if (!m) return []
    const attrs: Record<string, string> = {}
    for (const [, k, v] of m[2]!.matchAll(/(\w+)='((?:\|.|[^|'])*)'/g)) attrs[k!] = unescape(v!)
    return [{ name: m[1]!, attrs }]
  })
}

const teamcity = async (dir: string, args: string[] = []) => parseTc((await cli(dir, ['--reporter', 'teamcity', ...args])).stdout)
const node = (ms: Message[], name: string, nodeId: string) => ms.find((m) => m.name === name && m.attrs.nodeId === nodeId)
const byName = (ms: Message[], title: string) => ms.find((m) => m.name === 'testSuiteStarted' && m.attrs.name === title)!

// Worker startup time varies with load, so the intents wait for each other instead of for a fixed time.
// The pause after meeting lets the coordinator read both starts: each worker has its own message queue.
const MEETING = `import { existsSync, writeFileSync } from 'node:fs'
import { intent } from 'intended'
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const meet = (me, other) => async () => {
  writeFileSync(me, '')
  while (!existsSync(other)) await pause(10)
  await pause(500)
}
intent('slow one').given('a pause', meet('one.started', 'two.started')).then('it finished', () => {})
intent('slow two').given('a pause', meet('two.started', 'one.started')).then('it finished', () => {})
`

feature('TeamCity reporter', () => {
  intent('values survive escaping', () => {
    const text = "quotes ' pipes | [brackets]\nline\r\u2028x\u2029y\u0085z"
    expect(parseTc(`##teamcity[message text='${tcEscape(text)}']`)[0]!.attrs.text).toBe(text)
  })

  intent('the tree is consistent')
    .given(aProject('teamcity'))
    .when('running the whole fixture', async ({ dir }) => ({ ms: await teamcity(dir) }))
    .then('every parent was started earlier and is still open', ({ ms }) => {
      const open = new Set(['0'])
      for (const m of ms) {
        const { nodeId, parentNodeId } = m.attrs
        if (m.name === 'testSuiteStarted' || m.name === 'testStarted') {
          expect({ nodeId, parentOpen: open.has(parentNodeId!) }).toEqual({ nodeId, parentOpen: true })
          open.add(nodeId!)
        }
        if (m.name === 'testSuiteFinished' || m.name === 'testFinished') open.delete(nodeId!)
      }
      expect([...open]).toEqual(['0'])
    })
    .and('it starts and ends the run', ({ ms }) => {
      expect(ms[0]!.name).toBe('testingStarted')
      expect(ms.at(-1)!.name).toBe('testingFinished')
    })
    .and('features nest under the file, intents under features', ({ ms }) => {
      expect(node(ms, 'testSuiteStarted', 'cart.intent.ts::Cart > ')!.attrs).toMatchObject({ name: 'Cart', parentNodeId: 'cart.intent.ts' })
      expect(node(ms, 'testSuiteStarted', 'cart.intent.ts::Cart > Discounts > ')!.attrs).toMatchObject({ name: 'Discounts', parentNodeId: 'cart.intent.ts::Cart > ' })
      expect(byName(ms, 'ten percent off').attrs).toMatchObject({
        nodeId: 'cart.intent.ts::Cart > Discounts > ten percent off',
        parentNodeId: 'cart.intent.ts::Cart > Discounts > ',
        locationHint: 'intended://cart.intent.ts:5:5',
        metainfo: 'cart.intent.ts::Cart > Discounts > ten percent off',
      })
    })
    .and('steps carry their location and their intent id', ({ ms }) => {
      const id = 'cart.intent.ts::checkout without a session'
      expect(node(ms, 'testStarted', `${id}::step:0`)!.attrs).toMatchObject({ name: 'given no session', parentNodeId: id, locationHint: 'intended://cart.intent.ts:16:4', metainfo: id })
    })
    .and('a comparison failure carries expected and actual', ({ ms }) => {
      expect(node(ms, 'testFailed', 'cart.intent.ts::Cart > Discounts > free shipping::step:0')!.attrs).toMatchObject({ type: 'comparisonFailure', expected: '2', actual: '1' })
    })
    .and('skipped, todo and blocked are ignored with a reason', ({ ms }) => {
      expect(node(ms, 'testIgnored', 'cart.intent.ts::gift wrapping::(intent)')!.attrs.message).toBe('skipped')
      expect(node(ms, 'testIgnored', 'cart.intent.ts::loyalty points::(intent)')!.attrs.message).toBe('todo')
      expect(node(ms, 'testIgnored', 'cart.intent.ts::checkout without a session::step:1')!.attrs.message).toBe('blocked by an earlier step')
    })
    .and('an import error is a failed node under its file', ({ ms }) => {
      const started = node(ms, 'testStarted', 'broken.intent.ts::(error)')!
      expect(started.attrs.parentNodeId).toBe('broken.intent.ts')
      expect(node(ms, 'testFailed', 'broken.intent.ts::(error)')!.attrs.message).toContain('boom at import')
    })
    .and('a title with quotes, pipes and brackets comes through intact', ({ ms }) => {
      expect(byName(ms, "quotes ' pipes | [brackets]").attrs.nodeId).toBe("cart.intent.ts::quotes ' pipes | [brackets]")
    })
    .and('console output goes to its intent', ({ ms }) => {
      const out = ms.find((m) => m.name === 'testStdOut' && m.attrs.out?.includes('hello from cart'))
      expect(out?.attrs.nodeId).toBe('cart.intent.ts::logs while adding')
    })
    .and('the count is reported', async ({ dir, ms }) => {
      const total = (await runEvents(dir)).events.find((e) => e.type === 'run:end')
      expect(ms.find((m) => m.name === 'testCount')!.attrs.count).toBe(String(total?.type === 'run:end' && total.total))
    })
    .and('every message is one the IDE understands', ({ ms }) => {
      // The IDE prints any other message as raw text in the console.
      const known = ['testingStarted', 'testingFinished', 'testCount', 'testSuiteStarted', 'testSuiteFinished', 'testStarted', 'testFinished', 'testFailed', 'testIgnored', 'testStdOut', 'testStdErr']
      expect(ms.map((m) => m.name).filter((n) => !known.includes(n))).toEqual([])
    })

  intent('parallel intents keep their own steps')
    .given(aProject('teamcity'))
    .and('two intents that each wait for the other to start', ({ dir }) => writeFileSync(join(dir, 'slow.intent.ts'), MEETING))
    .when('running the slow file on two workers, one intent each', async ({ dir }) => ({ ms: await teamcity(dir, ['slow.intent.ts', '--workers', '2', '--isolation', 'intent', '--timeout', '30000']) }))
    .then('each step sits under the intent its id names', ({ ms }) => {
      const steps = ms.filter((m) => m.name === 'testStarted')
      expect(steps).toHaveLength(4)
      for (const s of steps) expect(s.attrs.nodeId!.startsWith(`${s.attrs.parentNodeId}::step:`)).toBe(true)
    })
    .and('the two intents overlap', ({ ms }) => {
      const at = (name: string, title: string) => ms.findIndex((m) => m.name === name && m.attrs.name === title)
      const [s1, e1, s2, e2] = [at('testSuiteStarted', 'slow one'), at('testSuiteFinished', 'slow one'), at('testSuiteStarted', 'slow two'), at('testSuiteFinished', 'slow two')]
      expect(s1 < e2 && s2 < e1).toBe(true)
    })

  intent('a retried intent shows only its final attempt')
    .given(aProject('flaky'))
    .when('running with one retry', async ({ dir }) => ({ ms: await teamcity(dir, ['--retries', '1', '--grep', 'first attempt']) }))
    .then('one set of steps', ({ ms }) => expect(ms.filter((m) => m.name === 'testStarted')).toHaveLength(1))
    .and('the intent says it was flaky', ({ ms }) => {
      const out = ms.find((m) => m.name === 'testStdOut' && m.attrs.nodeId === 'flaky.intent.ts::fails on the first attempt only')
      expect(out?.attrs.out).toBe('flaky: passed on attempt 2\n')
    })
})
