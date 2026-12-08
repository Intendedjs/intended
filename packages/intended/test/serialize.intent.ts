import { intent, expect } from 'intended'
import { renderSnapshot, snapshot } from '../src/format.ts'

class Account {
  balance = 100
  receipts: string[] = []
}

intent('class instances are tagged with $type and render like inspect')
  .when('snapshotting', () => ({ json: snapshot({ account: new Account() }) }))
  .then('$type is set', ({ json }) => expect(json).toEqual({ account: { $type: 'Account', balance: 100, receipts: [] } }))
  .and('it renders compactly', ({ json }) => expect(renderSnapshot(json)).toBe('{ account: Account { balance: 100, receipts: [] } }'))

intent('cycles, depth, sizes and odd values are bounded')
  .given('a nasty value', () => {
    const value: Record<string, unknown> = {
      deep: { a: { b: { c: { d: { e: 1 } } } } },
      long: 'x'.repeat(500),
      many: Array.from({ length: 60 }, (_, i) => i),
      fn: function named() {},
      big: 10n,
      buf: new Uint8Array(16),
      date: new Date(0),
      undef: undefined,
      err: new RangeError('nope'),
    }
    value.self = value
    return { value }
  })
  .when('snapshotting', ({ value }) => ({ json: snapshot(value) as Record<string, unknown> }))
  .then('cycles are marked', ({ json }) => expect(json.self).toBe('[Circular]'))
  .and('depth is capped at 4', ({ json }) => expect(json.deep).toEqual({ a: { b: { c: '[Object]' } } }))
  .and('long strings are cut', ({ json }) => expect(json.long).toBe(`${'x'.repeat(200)}… (500 chars)`))
  .and('long arrays are cut', ({ json }) => expect((json.many as unknown[]).at(-1)).toBe('… 10 more'))
  .and('odd values become strings', ({ json }) =>
    expect(json).toMatchObject({ fn: '[Function named]', big: '10n', buf: '[Uint8Array 16 bytes]', date: '1970-01-01T00:00:00.000Z', undef: '[undefined]', err: { $type: 'RangeError', message: 'nope' } }),
  )

intent('a custom redact hook hides extra keys')
  .when('snapshotting with a hook', () => ({ json: snapshot({ email: 'a@b.c', name: 'ann' }, (key, value) => (key === 'email' ? '[redacted]' : value)) }))
  .then('email is hidden', ({ json }) => expect(json).toEqual({ email: '[redacted]', name: 'ann' }))

intent('a getter that throws does not break the snapshot', () => {
  const tricky = Object.defineProperty({}, 'boom', { enumerable: true, get: () => { throw new Error('no') } })
  expect(snapshot(tricky)).toEqual({ boom: '[Getter threw]' })
})

intent('secret keys are redacted without hiding look-alikes')
  .when('snapshotting keys that look like passwords', () => ({
    json: snapshot({ password: 'a', userPassword: 'b', passwd: 'c', pass: 'd', db_pass: 'e', dbPass: 'f', passes: 8, passed: true, bypass: 'g' }),
  }))
  .then('real secrets are hidden', ({ json }) =>
    expect(json).toMatchObject({ password: '[redacted]', userPassword: '[redacted]', passwd: '[redacted]', pass: '[redacted]', db_pass: '[redacted]', dbPass: '[redacted]' }),
  )
  .and('counts and words that contain "pass" are kept', ({ json }) => expect(json).toMatchObject({ passes: 8, passed: true, bypass: 'g' }))
