import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature } from 'intended'
import { finalEnd, fixtureRun } from './helpers.ts'

const envs = fixtureRun('envsRun', 'envs')
const envLog = (dir: string) => readFileSync(join(dir, 'env.log'), 'utf8').trim().split('\n')

feature('Environments', () => {
  intent('every scope provides a typed handle')
    .given(envs)
    .then('the three intents using all scopes passed', ({ envsRun }) => {
      for (const i of [1, 2, 3]) expect(finalEnd(envsRun.events, `uses every scope ${i}`).status).toBe('passed')
    })

  intent('run scope starts once and stops last; worker scope once per worker; intent scope per intent')
    .given(envs)
    .when('reading the environment log', ({ envsRun }) => ({ log: envLog(envsRun.dir) }))
    .then('run setup happens once, first', ({ log }) => {
      expect(log[0]).toBe('run setup')
      expect(log.filter((l) => l === 'run setup')).toHaveLength(1)
    })
    .and('run teardown happens once, last', ({ log }) => {
      expect(log.at(-1)).toBe('run teardown')
      expect(log.filter((l) => l === 'run teardown')).toHaveLength(1)
    })
    .and('each worker sets up and tears down its db once', ({ log }) => {
      const setups = log.filter((l) => l.startsWith('worker setup'))
      expect(setups.length).toBeGreaterThanOrEqual(1)
      expect(new Set(setups).size).toBe(setups.length)
      expect(log.filter((l) => l.startsWith('worker teardown'))).toHaveLength(setups.length)
    })
    .and('intent scope tears down after every intent that used it, before worker teardown', ({ log }) => {
      const intentTeardowns = log.flatMap((l, i) => (l.startsWith('intent teardown') ? [i] : []))
      expect(intentTeardowns).toHaveLength(4)
      const firstWorkerTeardown = log.findIndex((l) => l.startsWith('worker teardown'))
      expect(Math.max(...intentTeardowns)).toBeLessThan(firstWorkerTeardown)
    })
    .and('namespaces are unique per intent', ({ log }) => {
      const ns = log.filter((l) => l.startsWith('intent teardown'))
      expect(new Set(ns).size).toBe(ns.length)
    })

  intent('a run-scoped environment missing from config fails with a clear message')
    .given(envs)
    .then('the error names the environment and the fix', ({ envsRun }) =>
      expect(finalEnd(envsRun.events, 'run environment missing from config').error?.message).toBe(
        'environment "notConfigured" has scope "run" but is not listed in config.environments, so it was never started',
      ),
    )
})

feature('Artifacts', () => {
  intent('attached files are reported on the failing intent')
    .given(envs)
    .when('reading the result', ({ envsRun }) => ({ end: finalEnd(envsRun.events, 'attaches an artifact') }))
    .then('the artifact is listed with its type', ({ end }) => {
      expect(end.artifacts).toHaveLength(1)
      expect(end.artifacts[0]).toMatchObject({ name: 'evidence', contentType: 'text/plain' })
    })
    .and('the file exists with its content', ({ end }) => expect(readFileSync(end.artifacts[0]!.path, 'utf8')).toBe('evidence'))
})
