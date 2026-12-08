// Type-level tests for context inference. Checked by `pnpm typecheck`; never executed.
import { expectTypeOf } from 'expect-type'
import { intent, step, type Tools } from 'intended'

class Account {
  balance: number
  constructor(balance: number) {
    this.balance = balance
  }
  receipts: string[] = []
  withdraw(n: number) {
    this.balance -= n
    return this.balance
  }
}

// Plain-object returns accumulate; non-object returns (number) are ignored.
intent('accumulates')
  .given('an account', () => ({ account: new Account(100) }))
  .and('a limit', () => ({ limit: 50 }))
  .when('withdrawing', ({ account }) => account.withdraw(30))
  .then('sees both', (ctx) => {
    expectTypeOf(ctx).toEqualTypeOf<Readonly<{ account: Account; limit: number }>>()
  })

// Async steps merge their awaited value; later keys override earlier ones.
intent('async and override')
  .given('a', async () => ({ x: 1, y: 'a' }))
  .given('b', () => ({ x: 'now a string' }))
  .then('typed', (ctx) => {
    expectTypeOf(ctx.x).toEqualTypeOf<string>()
    expectTypeOf(ctx.y).toEqualTypeOf<string>()
  })

// Class-instance returns are ignored, matching the runtime rule.
intent('class instance ignored')
  .given('returns an Account', () => new Account(1))
  .then('nothing merged', (ctx) => {
    expectTypeOf(ctx).toEqualTypeOf<Readonly<{}>>()
  })

// A step that always throws does not poison the context.
intent('never')
  .given('a', () => ({ a: 1 }))
  .when('throws', () => {
    throw new Error('x')
  })
  .then('still typed', ({ a }) => expectTypeOf(a).toEqualTypeOf<number>())

// when.catching adds error: unknown.
intent('catching')
  .given('a', () => ({ a: 1 }))
  .when.catching('boom', () => {
    throw new Error('boom')
  })
  .then('has error', (ctx) => expectTypeOf(ctx).toEqualTypeOf<Readonly<{ a: number; error: unknown }>>())

// Tools are the second argument.
intent('tools').given('t', (_ctx, t) => {
  expectTypeOf(t).toEqualTypeOf<Tools>()
  return { ns: t.namespace }
})

// Reusable steps declare the context they require.
const anAccount = (balance: number) => step(`an account with $${balance}`, () => ({ account: new Account(balance) }))
const withdraw = (n: number) => step(`withdraw $${n}`, ({ account }: { account: Account }) => ({ left: account.withdraw(n) }))

intent('reusable')
  .given(anAccount(10))
  .when(withdraw(3))
  .then('typed', (ctx) => expectTypeOf(ctx).toEqualTypeOf<Readonly<{ account: Account; left: number }>>())

// @ts-expect-error - withdraw requires an account in context
intent('missing requirement').when(withdraw(3))

// Ten-step chains keep inferring.
intent('long chain')
  .given('1', () => ({ a1: 1 }))
  .and('2', () => ({ a2: 2 }))
  .and('3', () => ({ a3: 3 }))
  .and('4', () => ({ a4: 4 }))
  .and('5', () => ({ a5: 5 }))
  .when('6', () => ({ a6: 6 }))
  .and('7', () => ({ a7: 7 }))
  .and('8', () => ({ a8: 8 }))
  .and('9', () => ({ a9: 9 }))
  .then('10', (ctx) => expectTypeOf(ctx.a1 + ctx.a9).toEqualTypeOf<number>())

// Step order is enforced by the types.
// @ts-expect-error - given cannot follow when
intent('order 1').when('w', () => {}).given('g', () => {})
// @ts-expect-error - when cannot follow then
intent('order 2').then('t', () => {}).when('w', () => {})
// @ts-expect-error - and needs a previous step
intent('order 3').and('a', () => {})

// Single-step form returns void, so chaining is a type error.
// @ts-expect-error - single-step form is not chainable
intent('single', () => {}).given('x', () => {})

// each rows are typed.
intent.each([
  { balance: 100, amount: 30 },
  { balance: 50, amount: 50 },
])('withdraw $amount from $balance', (it, row) => {
  expectTypeOf(row.balance).toEqualTypeOf<number>()
  return it.given('acct', () => ({ account: new Account(row.balance) }))
})

// Environments merge `{ [name]: handle }`.
import { defineEnvironment } from 'intended'
const db = defineEnvironment('db', { scope: 'worker', setup: () => ({ url: 'postgres://x' }) })
intent('environment').given(db).then('typed handle', ({ db }) => expectTypeOf(db.url).toEqualTypeOf<string>())

// Documented asymmetry (ADR 0002): interface-typed returns are not merged in the types.
interface Fetched {
  status: number
}
type FetchedAlias = { status: number }
declare const fetchInterface: () => Promise<Fetched>
declare const fetchAlias: () => Promise<FetchedAlias>
intent('interface vs alias')
  .given('interface', () => fetchInterface())
  .and('alias', () => fetchAlias())
  .then('only the alias merged', (ctx) => expectTypeOf(ctx).toEqualTypeOf<Readonly<{ status: number }>>())

// Tools.cleanup receives the final status.
intent('cleanup status').given('x', (_, t) => t.cleanup(({ status }) => expectTypeOf(status).toEqualTypeOf<import('intended').Status>()))
