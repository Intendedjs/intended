import { cpSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineEnvironment, intent, expect } from 'intended'
import { copyFixture, finalEnd, removeDir, runEvents, stepsOf } from '../../intended/test/helpers.ts'
import { cases } from './fixtures/page-checks/cases.ts'

const FIXTURE = fileURLToPath(new URL('./fixtures/page-checks/', import.meta.url))
const PACKAGE = fileURLToPath(new URL('../', import.meta.url))
const e2e = { tags: ['e2e'], timeout: 120_000 }

const pageChecks = defineEnvironment('pageChecks', {
  scope: 'worker',
  async setup() {
    const dir = copyFixture()
    cpSync(FIXTURE, dir, { recursive: true })
    mkdirSync(join(dir, 'node_modules', '@intendedjs'), { recursive: true })
    symlinkSync(PACKAGE, join(dir, 'node_modules', '@intendedjs', 'playwright'), process.platform === 'win32' ? 'junction' : 'dir')
    return { dir, ...(await runEvents(dir, ['--tag', 'e2e'])) }
  },
  teardown: ({ dir }) => removeDir(dir),
})

for (const { title, lines } of cases) {
  intent(`page checks: ${title}`, e2e)
    .given(pageChecks)
    .then('the error is attributed to the action that caused it', ({ pageChecks }) => {
      const steps = stepsOf(pageChecks.events, title)
      expect(steps.map((s) => s.status)).toEqual(['passed', 'passed', 'passed', lines ? 'failed' : 'passed', lines ? 'blocked' : 'passed'])
      expect(steps[2]?.title).toBe('opening the page')
      expect(steps[3]?.title).toBe('clicking')
      expect(finalEnd(pageChecks.events, title).status).toBe(lines ? 'failed' : 'passed')
      if (lines) {
        expect(steps[3]?.error?.message).toMatch(/^page errors during this step:\n  /)
        for (const line of lines) expect(steps[3]?.error?.message).toMatch(line)
      }
    })
}

intent('page checks do not blame a later step for a failed then', e2e)
  .given(pageChecks)
  .then('the original assertion wins and the next step passes', ({ pageChecks }) => {
    const steps = stepsOf(pageChecks.events, 'a failed then drains page errors')
    expect(steps.map((s) => s.status)).toEqual(['passed', 'passed', 'passed', 'failed', 'passed'])
    expect(steps[3]?.error?.message).toBe('expected 1 to be 2')
  })

intent('page checks fail the first navigation on a 500', e2e)
  .given(pageChecks)
  .then('about:blank does not hide the navigation failure', ({ pageChecks }) => {
    const steps = stepsOf(pageChecks.events, 'a first navigation 500 fails')
    expect(steps.map((s) => s.status)).toEqual(['passed', 'passed', 'failed', 'blocked'])
    expect(steps[2]?.error?.message).toMatch(/500 GET http:\/\/127\.0\.0\.1:\d+\/api\/500/)
  })

intent('page check evidence includes network problems and allowed errors', e2e)
  .given(pageChecks)
  .then('console-errors.txt keeps the collected problems', ({ pageChecks }) => {
    for (const [title, line] of [
      ['an own server error', /500 POST http:\/\/127\.0\.0\.1:\d+\/api\/500/],
      ['an own broken image', /broken image: http:\/\/127\.0\.0\.1:\d+\/missing\.png \(404\)/],
      ['a failed then drains page errors', /console error: own bug/],
      ['allowed problems stay in evidence', /console error: own bug \(on http:\/\/127\.0\.0\.1:\d+\/console\.html\) \(allowed\)/],
    ] as const) {
      const end = finalEnd(pageChecks.events, title)
      const artifact = end.artifacts.find((a) => a.name === 'console-errors')
      expect(artifact?.path).toMatch(/console-errors\.txt$/)
      expect(readFileSync(resolve(pageChecks.dir, artifact!.path), 'utf8')).toMatch(line)
    }
    const steps = stepsOf(pageChecks.events, 'allowed problems stay in evidence')
    expect(steps[3]?.status).toBe('passed')
    expect(steps[4]?.error?.message).toBe('deliberate failure')
  })

intent('page checks name the failing page when one step visits several pages', e2e)
  .given(pageChecks)
  .then('the failure names the page that logged the error, not the last one', ({ pageChecks }) => {
    const steps = stepsOf(pageChecks.events, 'one step visits several pages')
    expect(steps.map((s) => s.status)).toEqual(['passed', 'passed', 'failed', 'blocked'])
    expect(steps[2]?.error?.message).toMatch(/console error: own bug \(on http:\/\/127\.0\.0\.1:\d+\/console\.html\?first\)$/)
  })
