import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, type Tools } from 'intended'
import { cli, finalEnd, runEvents, tempProject } from './helpers.ts'

// Open once the expected cap is reached, proving overlap without making later attempts depend on future attempts.
async function barrier(t: Tools, size: number) {
  let active = 0
  let max = 0
  let starts = 0
  let opened = false
  const waiting: Socket[] = []
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    createInterface({ input: socket }).on('line', line => {
      if (line === 'start') {
        starts++
        max = Math.max(max, ++active)
        if (opened) socket.write('go\n')
        else {
          waiting.push(socket)
          if (waiting.length === size) {
            opened = true
            for (const ready of waiting.splice(0)) ready.write('go\n')
          }
        }
      } else {
        active--
        socket.write('bye\n')
      }
    })
  })
  t.cleanup(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return { port, state: () => ({ active, max, starts }) }
}

const WORK = `import { intent } from 'intended'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
export async function work(_, t) {
  const socket = createConnection(Number(process.env.BARRIER_PORT), '127.0.0.1')
  await once(socket, 'connect')
  const lines = createInterface({ input: socket })
  const replies = lines[Symbol.asyncIterator]()
  t.cleanup(async () => {
    socket.write('end\\n')
    await replies.next()
    lines.close()
    socket.end()
  })
  socket.write('start\\n')
  await replies.next()
}
`

for (const pool of ['threads', 'processes']) {
  intent(`named limits cap overlapping attempts globally and atomically (${pool})`, { timeout: 60_000 }, async (_, t) => {
    for (const mode of ['file', 'intent', 'concurrent', 'unlimited', 'serial']) {
      const cap = mode === 'unlimited' ? 3 : mode === 'serial' ? 1 : 2
      const gate = await barrier(t, cap)
      const dir = tempProject(t)
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
      writeFileSync(join(dir, 'intended.config.ts'), 'export default { limits: { db: 2, stripe: 2 }, maxConcurrency: 6, timeout: 15000 }')
      writeFileSync(join(dir, 'work.ts'), WORK)
      const declaration = (i: number) => `intent${mode === 'concurrent' || mode === 'serial' ? '.concurrent' : ''}('job ${i}', ${mode === 'unlimited' ? '{}' : `{ uses: ${i % 2 ? "['stripe', 'db', 'db']" : "['db', 'stripe']"} }`}, work)`
      if (mode === 'concurrent' || mode === 'serial') {
        writeFileSync(join(dir, 'jobs.intent.ts'), `import { intent } from 'intended'\nimport { work } from './work.ts'\n${Array.from({ length: 6 }, (_, i) => declaration(i)).join('\n')}`)
      } else {
        for (let i = 0; i < 6; i++) writeFileSync(join(dir, `${i}.intent.ts`), `import { intent } from 'intended'\nimport { work } from './work.ts'\n${declaration(i)}`)
      }
      const result = await runEvents(dir, ['--pool', pool, '--workers', mode === 'concurrent' ? '1' : '6', '--isolation', mode === 'intent' || mode === 'serial' ? mode : 'file', '--repeat', '2'], { BARRIER_PORT: String(gate.port) })
      expect(result.code).toBe(0)
      expect(gate.state()).toMatchObject({ active: 0, starts: 12 })
      if (mode === 'unlimited') expect(gate.state().max).toBeGreaterThan(2)
      else expect(gate.state().max).toBe(cap)
      expect(result.events.filter(e => e.type === 'intent:end' && e.status !== 'passed')).toEqual([])
      expect(result.events.at(-1)).toMatchObject({ total: 6, passed: 6 })
    }
  })

  intent(`waiting excludes soft and hard deadlines; cleanup holds the limit (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'intended.config.ts'), 'export default { limits: { db: 1 }, workers: 1 }')
    writeFileSync(join(dir, 'waiting.intent.ts'), `import { intent, expect } from 'intended'
let cleaned = false
intent.concurrent('holder', { uses: ['db'] }, (_, t) => {
  t.cleanup(async () => {
    await new Promise(resolve => setTimeout(resolve, 2300))
    cleaned = true
  })
})
intent.concurrent('waiter', { uses: ['db'], timeout: 50 }, () => expect(cleaned).toBe(true))
intent.concurrent('unrestricted', () => {})`)
    const result = await runEvents(dir, ['--pool', pool])
    expect(result.code).toBe(0)
    expect(finalEnd(result.events, 'waiter').status).toBe('passed')
    expect(result.events.filter(e => e.type === 'intent:start').map(e => e.title)).toEqual(['unrestricted', 'holder', 'waiter'])
  })

  intent(`a waiter blocked on one limit does not hold up intents that use another (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'intended.config.ts'), 'export default { limits: { a: 1, b: 1 }, workers: 1 }')
    // holder keeps a until other runs; waiter queues for a first. If other waited behind it, holder would time out.
    writeFileSync(join(dir, 'queue.intent.ts'), `import { intent } from 'intended'
let release
const released = new Promise(resolve => { release = resolve })
intent.concurrent('holder', { uses: ['a'], timeout: 2000 }, () => released)
intent.concurrent('waiter', { uses: ['a'] }, () => {})
intent.concurrent('other', { uses: ['b'] }, () => release())`)
    const result = await runEvents(dir, ['--pool', pool])
    expect(result.code).toBe(0)
    expect(result.events.filter(e => e.type === 'intent:start').map(e => e.title)).toEqual(['holder', 'other', 'waiter'])
  })

  intent(`crashed and timed out workers release limits and requeue their waiters (${pool})`, async (_, t) => {
    for (const crash of [true, false]) {
      const dir = tempProject(t)
      writeFileSync(join(dir, 'intended.config.ts'), 'export default { limits: { db: 1 }, workers: 1 }')
      writeFileSync(join(dir, 'crash.intent.ts'), `import { intent } from 'intended'
intent.concurrent('culprit', { uses: ['db'], timeout: 50 }, () => { ${crash ? 'process.exit(7)' : 'for (;;) {}'} })
intent.concurrent('survivor', { uses: ['db'] }, () => {})`)
      const result = await runEvents(dir, ['--pool', pool])
      expect(result.code).toBe(1)
      expect(finalEnd(result.events, 'culprit').status).toBe(crash ? 'crashed' : 'timeout')
      expect(finalEnd(result.events, 'survivor').status).toBe('passed')
      expect(result.events.at(-1)).toMatchObject({ failed: 1, passed: 1 })
    }
  })

  intent(`bail cancels limit waiters and each retry reacquires (${pool})`, async (_, t) => {
    const dir = tempProject(t)
    writeFileSync(join(dir, 'intended.config.ts'), 'export default { limits: { db: 1 }, workers: 1 }')
    writeFileSync(join(dir, 'retry.intent.ts'), `import { intent, expect } from 'intended'
import { appendFileSync } from 'node:fs'
intent.concurrent('retry', { uses: ['db'], retries: 1 }, (_, t) => {
  appendFileSync('order.txt', 'retry' + t.attempt + '\\n')
  expect(t.attempt).toBe(2)
})
intent.concurrent('neighbor', { uses: ['db'] }, () => appendFileSync('order.txt', 'neighbor\\n'))`)
    const result = await runEvents(dir, ['--pool', pool])
    expect(result.code).toBe(0)
    expect(readFileSync(join(dir, 'order.txt'), 'utf8')).toBe('retry1\nneighbor\nretry2\n')
    const bail = await runEvents(dir, ['--pool', pool, '--bail', '--retries', '0', '--repeat', '2', '--pass-rate', '1'])
    expect(bail.code).toBe(1)
    expect(bail.events.at(-1)).toMatchObject({ type: 'run:end', failed: 1 })
    writeFileSync(join(dir, 'retry.intent.ts'), `import { intent } from 'intended'
let notify
const started = new Promise(resolve => { notify = resolve })
intent.concurrent('trigger', async () => { await started; throw new Error('bail') })
intent.concurrent('active', { uses: ['db'], retries: 1 }, async (_, t) => {
  if (t.attempt === 1) {
    notify()
    await new Promise(resolve => setImmediate(resolve))
    throw new Error('retry')
  }
})
intent.concurrent('pending', { uses: ['db'] }, () => { throw new Error('must not start') })`)
    const stopped = await runEvents(dir, ['--pool', pool, '--bail'])
    expect(stopped.code).toBe(1)
    expect(finalEnd(stopped.events, 'active')).toMatchObject({ status: 'flaky', attempt: 2 })
    expect(stopped.events.filter(e => e.type === 'intent:start' && e.title === 'pending')).toEqual([])
  })
}

intent('unknown limits are discovery errors, invalid uses and config are rejected', async (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'bad.intent.ts'), "import { intent } from 'intended'\nintent('unknown', { uses: ['db', 'toString'] }, () => { throw new Error('must not execute') })")
  for (const pool of ['threads', 'processes']) {
    const result = await runEvents(dir, ['--pool', pool])
    expect(result.code).toBe(1)
    expect(result.events.find(e => e.type === 'run:error')?.message).toContain('uses unknown limit(s): db, toString')
    expect(result.events.filter(e => e.type === 'intent:start')).toEqual([])
    const listed = await cli(dir, ['list', '--json', '--pool', pool])
    expect(listed.code).toBe(1)
    expect(JSON.parse(listed.stdout).errors[0].message).toContain('unknown limit')
  }
  for (const uses of ["'db'", '[1]', "['']", "[' ']", 'null', 'Array(1)']) {
    writeFileSync(join(dir, 'bad.intent.ts'), `import { intent } from 'intended'\nintent('invalid', { uses: ${uses} }, () => {})`)
    const result = await runEvents(dir)
    expect(result.code).toBe(1)
    expect(result.events.find(e => e.type === 'run:error')?.message).toContain('uses must be an array of non-empty strings')
  }
  let configIndex = 0
  for (const limits of ['{ db: 0 }', '{ db: -1 }', '{ db: 1.5 }', '{ db: Infinity }', "{ db: '2' }", "{ '': 1 }", '[]', 'null']) {
    const config = `bad-${configIndex++}.mjs`
    writeFileSync(join(dir, config), `export default { limits: ${limits} }`)
    const result = await runEvents(dir, ['--config', config])
    expect(result.code).toBe(2)
    expect(result.events.find(e => e.type === 'run:error')?.message).toContain('limits must be an object')
  }
})
