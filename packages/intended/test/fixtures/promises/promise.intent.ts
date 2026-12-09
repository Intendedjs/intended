import { intent, expect, feature } from 'intended'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const load = async () => { await sleep(5); return [{ n: 1 }, { n: 2 }] }

// Rows loaded with top-level await before declaring
const rows = await load()

intent('async steps merge resolved objects')
  .given('a user', async () => { await sleep(5); return { user: { name: 'ada' } } })
  .when('saving', async ({ user }) => ({ saved: await Promise.resolve({ ...user, id: 1 }) }))
  .then('it resolves', async ({ saved }) => expect(saved).toEqual({ name: 'ada', id: 1 }))

intent('a returned promise is awaited', () => sleep(5).then(() => expect(1).toBe(1)))
intent('resolves and rejects', async () => {
  await expect(Promise.resolve(2)).resolves.toBe(2)
  await expect(Promise.reject(new Error('no'))).rejects.toThrow('no')
})
intent('when.catching an async rejection')
  .when.catching('failing', async () => { await sleep(1); throw new Error('boom') })
  .then('the error is in context', ({ error }) => expect(error).toBeInstanceOf(Error))
intent('a rejected promise fails the intent', () => Promise.reject(new Error('rejected on purpose')))
intent('a promise that never settles times out', { timeout: 100 }, () => new Promise(() => {}))
intent.each(rows)('row $n from an awaited source', async ({ n }) => expect(n).toBeGreaterThan(0))
feature('loaded', () => intent.each(rows)('row $n inside a feature', ({ n }) => expect(n).toBeGreaterThan(0)))
