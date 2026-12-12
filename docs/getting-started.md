# Write your first intent

You will install Intended, run two intents, and read a failure that names the broken step, the values, and the command that reruns just that intent.

## What you need

Node.js 22.18 or newer. Intended runs `.intent.ts` files directly. There is no compile step and the core package has no required runtime dependencies. Any `package.json` works: TypeScript files that use `import`/`export` load as ES modules even under `"type": "commonjs"` (which `npm init -y` writes), and files that use `require` stay CommonJS. [JSX component tests](configuration.md#jsx-and-dom-component-tests) additionally need TypeScript installed.

## Step 1: Install

```sh
npm i -D intended
```

## Step 2: Write a file

Create `test/account.intent.ts`:

```ts
import { intent, expect } from 'intended'

class Account {
  balance: number
  constructor(balance: number) {
    this.balance = balance
  }
  withdraw(amount: number) {
    if (amount > this.balance) throw new Error('insufficient funds')
    this.balance -= amount
  }
}

intent('withdrawing cash')
  .given('an account with $100', () => ({ account: new Account(100) }))
  .when('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))

intent('overdrawing is refused')
  .given('an account with $10', () => ({ account: new Account(10) }))
  .when.catching('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the withdrawal fails', ({ error }) => expect(error).toBeInstanceOf(Error))
  .and('the balance is unchanged', ({ account }) => expect(account.balance).toBe(10))
```

`given` returns `{ account }`, so `when` and `then` receive `account` with its type. `when.catching` runs a step that is supposed to throw and stores the thrown value as `error`.

## Step 3: Run it

```sh
npx intended
```

Both intents pass. Intended discovers `**/*.intent.ts` from the current directory and skips `node_modules`, `dist`, `.intended` and `.git`. On a terminal it prints a tree. Piped, or in CI, it prints one summary line.

## Step 4: Read a failure

Change `toBe(70)` to `toBe(80)` and run again. The withdrawal still leaves 70, so that `then` fails and the other intent still passes. On a terminal the bottom of the tree looks like this (the milliseconds move):

```
✗ withdrawing cash  test/account.intent.ts:14:1
  ✓ given an account with $100
  ✓ when the user withdraws $30
  ✗ then the balance is $70
      expected 70 to be 80
      at test/account.intent.ts:17:72
  context: { account: Account { balance: 70 } }
  rerun: intended run --id 'test/account.intent.ts::withdrawing cash'

1 failed, 1 passed (2) in 150ms
```

The passing steps stay visible, the assertion names both values, and `rerun` is a command that runs only the failed intent. Put the expectation back to `70`.

A failing `given` or `when` stops the later steps. Every `then` still runs, so one attempt lists every broken outcome.

## Step 5: Name a group

```ts
import { feature, intent, expect } from 'intended'

feature('Account', () => {
  intent('withdrawing cash', { tags: ['unit'], timeout: 1_000 })
    .given('an account with $100', () => ({ account: new Account(100) }))
    .when('the user withdraws $30', ({ account }) => {
      account.withdraw(30)
      return { withdrawn: 30 }
    })
    .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))
})
```

The intent id becomes `test/account.intent.ts::Account > withdrawing cash`. `--tag unit` selects it. `timeout` is milliseconds for that intent.

`feature` is a label. It does not share variables with the intents inside it, and it does not run hooks.

## What you can do next

- [Writing intents](writing-intents.md) covers tables, reusable steps, and the tools argument.
- [Configuration](configuration.md) covers `intended.config.ts` once the defaults are not enough.
- `npx intended init` writes a config file, `test/example.intent.ts` and a `.gitignore` entry for `.intended/`. `--e2e` adds a Playwright sketch. `--agents` adds an `AGENTS.md` section.
- The [shop example](../examples/shop/README.md) is the same ideas applied to a small application.
