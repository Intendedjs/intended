import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { intent, expect } from 'intended'
import { finalEnd, runEvents, tempProject } from './helpers.ts'

const require = createRequire(import.meta.url)
const Ajv = require('ajv/dist/2020').default
const validate = new Ajv({ strict: true, validateFormats: false }).compile(JSON.parse(readFileSync(new URL('../schema/events.v1.json', import.meta.url), 'utf8')))

for (const pool of ['threads', 'processes']) {
  intent(`metrics survive attempts, reports and the result cache (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'metrics.intent.ts'), `import { intent, expect } from 'intended'
intent('measured', (_, t) => {
  t.metric('latency<&"', 1)
  t.metric('latency<&"', t.attempt / 2)
  t.metric('__proto__', -2)
  if (t.attempt === 1) t.metric('first only', 9)
  if (t.attempt === 2) throw new Error('second attempt fails')
})
intent('retried', (_, t) => {
  t.metric('attempt', t.attempt)
  if (t.attempt === 1) { t.metric('first only', 1); throw new Error('retry') }
})
intent('plain', () => {})
intent('failed', (_, t) => { t.metric('failure size', 0); throw new Error('failed') })
intent('skipped', (_, t) => { t.metric('skip size', -1); t.skip() })
intent('validates', (_, t) => {
  for (const name of ['', ' ', null, 1]) expect(() => t.metric(name, 1)).toThrow('non-empty string')
  for (const value of [NaN, Infinity, -Infinity, '1', null]) expect(() => t.metric('bad', value)).toThrow('finite number')
  t.cleanup(() => expect(() => t.metric('late', 1)).toThrow('only available during intent steps'))
})`)
    const result = await runEvents(dir, ['--pool', pool, '--repeat', '3', '--reporter', 'html=report', '--reporter', 'junit=results.xml'])
    expect(result.code).toBe(1)
    const end = finalEnd(result.events, 'measured')
    expect(end).toMatchObject({ status: 'flaky', metrics: { 'latency<&"': 1.5, ['__proto__']: -2 } })
    expect(end.metrics).not.toHaveProperty('first only')
    expect(finalEnd(result.events, 'plain')).not.toHaveProperty('metrics')
    expect(finalEnd(result.events, 'validates')).toMatchObject({ status: 'passed' })
    for (const event of result.events) expect(validate(event)).toBe(true)
    const html = readFileSync(join(dir, 'report/index.html'), 'utf8')
    expect(html).toContain('<h4>Metrics</h4>')
    expect(html).toContain('latency&lt;&amp;&quot;')
    expect(html).toContain('1.5')
    expect(readFileSync(join(dir, 'results.xml'), 'utf8')).toContain('<property name="latency&lt;&amp;&quot;" value="1.5"/>')
    expect(readFileSync(join(dir, 'results.xml'), 'utf8')).toContain('<property name="failure size" value="0"/>')
    expect(readFileSync(join(dir, 'results.xml'), 'utf8')).toContain('<property name="skip size" value="-1"/>')
    const cache = JSON.parse(readFileSync(join(dir, '.intended/last-run.json'), 'utf8'))
    expect(cache.results[end.id].end.metrics).toEqual(end.metrics)
    const retried = await runEvents(dir, ['--pool', pool, '--grep', 'retried', '--retries', '2'])
    expect(finalEnd(retried.events, 'retried')).toMatchObject({ status: 'flaky', attempt: 2, metrics: { attempt: 2 } })
    expect(finalEnd(retried.events, 'retried').metrics).not.toHaveProperty('first only')
  })
}
