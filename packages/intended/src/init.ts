import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const CONFIG = `import { defineConfig } from 'intended'

export default defineConfig({
  // include: ['**/*.intent.ts'],
  // timeout: 5_000,
  // isolation: 'file',
})
`

const EXAMPLE = `import { intent, expect } from 'intended'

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
`

export const AGENT_GUIDE = `## Testing with Intended

Tests are \`*.intent.ts\` files using given/when/then with typed context.

- Write one behavior per intent: \`intent('<behavior in plain words>')\`.
- Thread state through context: a \`given\`/\`when\` step returns a plain object, and later steps receive it typed.
  Never use \`let\` variables shared across steps or intents, and never use module-level mutable state.
- \`then\` steps only assert. They are soft: all of them run, so split independent outcomes into separate \`then\`/\`and\` steps.
- Expected errors: \`.when.catching('...', fn)\` puts \`error\` in the context.
- Teardown: \`(ctx, t) => { t.cleanup(() => ...) }\`. Unique data per intent: \`t.namespace\`.
- Reusable steps: \`step(title, fn)\` values, parameterized by plain functions. Several steps: \`steps(title, (it) => it.given(...).and(...))\`, added with \`.given(group)\` (or \`.when\`/\`.then\` for action and check groups). Shared intents: a function that declares them, called from each intent file.
- Mocks and fake timers: \`t.mock.fn()\`, \`t.mock.method(obj, 'name')\`, \`t.mock.timers\`. Restored automatically.
- Snapshots: \`expect(value).toMatchSnapshot()\`. Only run \`npx intended -u\` when the new output is intended, and say so: a snapshot diff is a behavior change.

Loop:

1. \`npx intended list --json\` to see existing intents (no execution).
2. \`npx intended --reporter compact\` to run. Each failure prints its failing step, diff, context and a rerun command.
3. Fix, then run the printed \`rerun:\` command, or \`npx intended rerun --failed\`.
4. With MCP: \`list_intents\`, \`run_intents\`, \`get_failure\`, \`rerun_failed\`.
`

const SKILL = `---
name: intended
description: Write and run Intended (given/when/then) tests. Use when adding or fixing *.intent.ts files or when tests fail.
---

${AGENT_GUIDE}`

const E2E_SUPPORT = `import { spawn } from 'node:child_process'
import { defineEnvironment } from 'intended'

/** Starts the app once per run and waits until it answers. Adjust the command and port for your app. */
export const app = defineEnvironment('app', {
  scope: 'run',
  async setup() {
    const port = 4173
    const url = \`http://127.0.0.1:\${port}\`
    const child = spawn('npm', ['run', 'dev', '--', '--port', String(port)], { stdio: 'ignore', detached: true })
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(url)).ok) return { url, pid: child.pid! }
      } catch {}
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error(\`app did not start on \${url}\`)
  },
  teardown: ({ pid }) => process.kill(-pid),
})
`

const E2E_EXAMPLE = `import { intent } from 'intended'
import { browser, expect } from '@intendedjs/playwright'
import { app } from './support.ts'

intent('the home page loads', { tags: ['e2e'] })
  .given(app)
  .and(browser())
  .when('the user opens the home page', ({ page, app }) => page.goto(app.url))
  .then('the page has a heading', ({ page }) => expect(page.getByRole('heading').first()).toBeVisible())
`

const E2E_CONFIG = `import { defineConfig } from 'intended'
import { app } from './e2e/support.ts'

export default defineConfig({
  environments: [app],
  projects: {
    e2e: { timeout: 30_000, pool: 'processes', retries: 1 },
  },
})
`

const E2E_WORKFLOW = `name: e2e
on: [push, pull_request]
jobs:
  e2e:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        shard: [1, 2, 3, 4]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx intended --tag e2e --shard \${{ matrix.shard }}/4 --reporter compact --reporter junit=reports/junit.xml
      - if: always()
        uses: actions/upload-artifact@v4
        with:
          name: e2e-\${{ matrix.shard }}
          path: |
            reports/
            .intended/artifacts/
`

export function init(root: string, opts: { e2e: boolean; agents: boolean }, log: (line: string) => void): void {
  const write = (rel: string, content: string) => {
    const path = join(root, rel)
    if (existsSync(path)) return log(`skip   ${rel} (exists)`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    log(`create ${rel}`)
  }
  write('intended.config.ts', opts.e2e ? E2E_CONFIG : CONFIG)
  write('test/example.intent.ts', EXAMPLE)
  if (opts.e2e) {
    write('e2e/support.ts', E2E_SUPPORT)
    write('e2e/home.intent.ts', E2E_EXAMPLE)
    write('.github/workflows/intended-e2e.yml', E2E_WORKFLOW)
    log('next   npm i -D @intendedjs/playwright && npx playwright install chromium')
  }
  if (opts.agents) {
    const agents = join(root, 'AGENTS.md')
    const current = existsSync(agents) ? readFileSync(agents, 'utf8') : ''
    if (current.includes('## Testing with Intended')) log('skip   AGENTS.md (already has an Intended section)')
    else {
      appendFileSync(agents, (current && !current.endsWith('\n\n') ? '\n' : '') + AGENT_GUIDE)
      log(`${current ? 'update' : 'create'} AGENTS.md`)
    }
    write('.claude/skills/intended/SKILL.md', SKILL)
  }
  const gitignore = join(root, '.gitignore')
  const ignored = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : ''
  if (!/^\.intended\/?$/m.test(ignored)) {
    appendFileSync(gitignore, `${ignored && !ignored.endsWith('\n') ? '\n' : ''}.intended/\n`)
    log('update .gitignore')
  }
  log('run    npx intended')
}
