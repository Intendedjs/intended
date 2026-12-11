// Type-level tests for context inference. Checked by `pnpm typecheck`; never executed.
import { expectTypeOf } from 'expect-type'
import { automock, defineConfig, intent, step, type RunEvent, type Tools } from 'intended'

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

// each: the row is the starting context, typed, and later steps see it merged with what they return.
intent
  .each([
    { balance: 100, amount: 30 },
    { balance: 50, amount: 50 },
  ])('withdraw $amount from $balance')
  .given('an account', ({ balance }) => ({ account: new Account(balance) }))
  .when('withdrawing', ({ account, amount }) => {
    expectTypeOf(amount).toEqualTypeOf<number>()
    account.withdraw(amount)
  })
  .then('the balance drops', ({ account, balance }) => expectTypeOf({ account, balance }).toEqualTypeOf<{ account: Account; balance: number }>())

// each single-step form gets the row; primitive rows arrive as `value`.
intent.each([{ a: 1, b: 2, sum: 3 }])('adds $a and $b', ({ a, b, sum }) => expectTypeOf(a + b).toEqualTypeOf(sum))
intent.each([1, 2])('$value is positive', ({ value }) => expectTypeOf(value).toEqualTypeOf<number>())
intent.skip.each(['x'])('skipped $value', { tags: ['slow'] }, ({ value }) => expectTypeOf(value).toEqualTypeOf<string>())
// @ts-expect-error - the row has no such key
intent.each([{ a: 1 }])('no key', ({ missing }) => missing)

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

// steps(): reusable groups. Setup groups add to the context; check groups require what they read.
import { steps, type IntentStart } from 'intended'
const aCustomer = steps('a customer', (it) => it.given('named', () => ({ name: 'ada' })).and('aged', () => ({ age: 36 })))
const isAdult = steps('an adult', (it: IntentStart<{ age: number }>) => it.then('18 or older', ({ age }) => expectTypeOf(age).toEqualTypeOf<number>()))
const ordering = steps('ordering', (it: IntentStart<{ name: string }>) => it.when('placing an order', ({ name }) => ({ order: { by: name } })))

intent('groups merge and check context')
  .given(aCustomer)
  .when(ordering)
  .then(isAdult)
  .and('sees everything', ({ name, age, order }) => expectTypeOf({ name, age, order }).toEqualTypeOf<{ name: string; age: number; order: { by: string } }>())

// @ts-expect-error - isAdult needs `age`, which nothing provided
intent('missing context').then(isAdult)
// @ts-expect-error - a setup group goes in .given(), not .then()
intent('wrong place').then(aCustomer)
// @ts-expect-error - a check group cannot open the setup
intent('wrong place 2').given(aCustomer).and(isAdult)

// Automocked exports retain signatures and expose typed Node mock contexts, including class methods.
const automatic = automock({ save: (value: string): number => value.length, Account })
expectTypeOf(automatic.save('x')).toEqualTypeOf<number>()
automatic.save.mock.mockImplementation(value => value.length + 1)
// @ts-expect-error the original function signature is retained
automatic.save(1)
// @ts-expect-error mock implementations must have the original return type
automatic.save.mock.mockImplementation(() => 'wrong')
const automaticAccount = new automatic.Account(10)
automaticAccount.withdraw.mock.mockImplementation(value => value + 1)
expectTypeOf(automaticAccount.withdraw(1)).toEqualTypeOf<number>()
// @ts-expect-error constructor arguments retain their types
new automatic.Account('wrong')

// Runtime control remains a service; its calls do not add context fields.
intent('runtime control types', { retries: 2 }).given('tools', (_, t) => {
  expectTypeOf(t.skip).returns.toEqualTypeOf<never>()
  expectTypeOf(t.retries()).toEqualTypeOf<number>()
  expectTypeOf(t.retries(0)).toEqualTypeOf<void>()
  // @ts-expect-error retries takes a number
  t.retries('2')
})
// @ts-expect-error retry options are numbers
intent('invalid retry option', { retries: '2' }, () => {})

intent('named resources and measurements', { uses: ['db'] }, (_, t) => {
  expectTypeOf(t.metric('latency', 1.5)).toEqualTypeOf<void>()
  // @ts-expect-error - measurements are numeric
  t.metric('latency', 'fast')
  // @ts-expect-error - measurement names are strings
  t.metric(1, 2)
})
// @ts-expect-error - resource names are strings
intent('invalid resource type', { uses: [1] }, () => {})
defineConfig({ limits: { db: 2 }, passRate: 0.9 })
// @ts-expect-error - caps are numbers
defineConfig({ limits: { db: '2' } })
// @ts-expect-error - pass rates are numbers
defineConfig({ passRate: '0.9' })
expectTypeOf<Extract<RunEvent, { type: 'intent:end' }>['metrics']>().toEqualTypeOf<Record<string, number> | undefined>()
