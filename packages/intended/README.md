# intended

Given/when/then tests for TypeScript, where state flows through typed context instead of closures, scenarios run in parallel safely, and the output is built for both people and AI agents.

> **Status: pre-release.** The API may change before 1.0. Feedback and bug reports are welcome on [GitHub](https://github.com/Intendedjs/intended/issues).

- **Typed context.** Each step returns what it creates, and later steps receive it, fully typed, with no annotations.
- **Safe parallelism.** Scenarios share nothing, so they run across worker threads or processes.
- **Agent-native output.** A versioned NDJSON event stream, stable IDs, compact failures with exact rerun commands, `list --json` discovery and an [MCP server](https://www.npmjs.com/package/@intendedjs/mcp).
- **Zero config.** Node 22.18+ runs `.intent.ts` files directly. No build step and no runtime dependencies.

## Quickstart

```sh
npm i -D intended
```

Create `test/account.intent.ts`:

<!-- quickstart:start -->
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
<!-- quickstart:end -->

Run it:

```sh
npx intended
```

When something fails, you get exactly what you need to fix it:

```
✗ withdrawing cash  test/account.intent.ts:15:1
  ✓ given an account with $100
  ✓ when the user withdraws $30
  ✗ then the balance is $70
      expected 100 to be 70
      at test/account.intent.ts:18:59
  context: { account: Account { balance: 100 } }
  rerun: intended run --id 'test/account.intent.ts::withdrawing cash'

1 failed, 1 passed (2) in 212ms
```

`npx intended init` adds a config and an example; `npx intended init --agents` also teaches your coding agent the idioms.

## Documentation

[intendedjs.com](https://intendedjs.com/): [getting started](https://intendedjs.com/getting-started/), [writing intents](https://intendedjs.com/writing-intents/), [assertions](https://intendedjs.com/assertions/), [configuration](https://intendedjs.com/configuration/), [CLI](https://intendedjs.com/cli/) and [agents](https://intendedjs.com/agents/).

## Related packages

| Package | Purpose |
| --- | --- |
| [`@intendedjs/playwright`](https://www.npmjs.com/package/@intendedjs/playwright) | Browser end-to-end tests |
| [`@intendedjs/http`](https://www.npmjs.com/package/@intendedjs/http) | Typed HTTP client and `api()` step |
| [`@intendedjs/mcp`](https://www.npmjs.com/package/@intendedjs/mcp) | MCP server for AI agents |
| [`@intendedjs/codemod`](https://www.npmjs.com/package/@intendedjs/codemod) | Convert Jest, Vitest, Mocha and node:test suites |

## License

[MIT](https://github.com/Intendedjs/intended/blob/main/LICENSE)
