import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { intent, expect, feature, step } from 'intended'
import { cli, runEvents, tempProject } from './helpers.ts'

const README = fileURLToPath(new URL('../../../README.md', import.meta.url))

const anEmptyProject = step('an empty project', (_, t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  return { dir }
})

feature('Quickstart', () => {
  intent('the README quickstart works as written')
    .given(anEmptyProject)
    .and('the quickstart file from the README', ({ dir }) => {
      const md = readFileSync(README, 'utf8')
      const code = /<!-- quickstart:start -->\n```ts\n([\s\S]*?)```\n<!-- quickstart:end -->/.exec(md)?.[1]
      if (!code) throw new Error('quickstart block not found in README.md')
      mkdirSync(join(dir, 'test'))
      writeFileSync(join(dir, 'test/account.intent.ts'), code)
    })
    .when('running npx intended with no config', async ({ dir }) => ({ out: await cli(dir, []) }))
    .then('it passes', ({ out }) => {
      expect(out.code).toBe(0)
      expect(out.stdout).toMatch(/^✓ 2 passed \(2\) in \d+ms\n$/)
    })

  intent('the npm README shows the same quickstart', () => {
    const block = (file: string) => /<!-- quickstart:start -->[\s\S]*?<!-- quickstart:end -->/.exec(readFileSync(file, 'utf8'))?.[0]
    expect(block(fileURLToPath(new URL('../README.md', import.meta.url)))).toBe(block(README))
  })
})

feature('init', () => {
  intent('init scaffolds a config and an example that passes')
    .given(anEmptyProject)
    .when('running intended init', async ({ dir }) => ({ init: await cli(dir, ['init']) }))
    .and('running the suite', async ({ dir }) => ({ run: await cli(dir, []) }))
    .then('it reports what it created', ({ init }) =>
      expect(init.stdout).toBe('create intended.config.ts\ncreate test/example.intent.ts\nupdate .gitignore\nrun    npx intended\n'),
    )
    .and('the example passes', ({ run }) => expect(run.code).toBe(0))
    .and('a second init changes nothing', async ({ dir }) => expect((await cli(dir, ['init'])).stdout).toContain('skip   intended.config.ts (exists)'))

  intent('init --agents writes agent guidance and a skill, without duplicating it')
    .given(anEmptyProject)
    .and('an existing AGENTS.md', ({ dir }) => writeFileSync(join(dir, 'AGENTS.md'), '# Agents\n\nBe nice.\n'))
    .when('running init --agents twice', async ({ dir }) => {
      await cli(dir, ['init', '--agents'])
      await cli(dir, ['init', '--agents'])
    })
    .then('AGENTS.md keeps its content and has one Intended section', ({ dir }) => {
      const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
      expect(agents.startsWith('# Agents\n\nBe nice.\n\n## Testing with Intended')).toBe(true)
      expect(agents.split('## Testing with Intended')).toHaveLength(2)
    })
    .and('the skill file has frontmatter', ({ dir }) =>
      expect(readFileSync(join(dir, '.claude/skills/intended/SKILL.md'), 'utf8')).toMatch(/^---\nname: intended\ndescription: /),
    )

  intent('init --e2e scaffolds an environment, an example flow and CI')
    .given(anEmptyProject)
    .when('running init --e2e', async ({ dir }) => ({ out: await cli(dir, ['init', '--e2e']) }))
    .then('the files exist', ({ dir }) => {
      for (const f of ['intended.config.ts', 'e2e/support.ts', 'e2e/home.intent.ts', '.github/workflows/intended-e2e.yml']) expect(existsSync(join(dir, f))).toBe(true)
    })
    .and('the config registers the run environment and an e2e project', ({ dir }) => {
      const config = readFileSync(join(dir, 'intended.config.ts'), 'utf8')
      expect(config).toContain('environments: [app]')
      expect(config).toContain("e2e: { timeout: 30_000, pool: 'processes', retries: 1 }")
    })
    .and('the CI workflow shards and uploads artifacts', ({ dir }) => {
      const ci = readFileSync(join(dir, '.github/workflows/intended-e2e.yml'), 'utf8')
      expect(ci).toContain('--shard ${{ matrix.shard }}/4')
      expect(ci).toContain('.intended/artifacts/')
    })
    .and('the e2e files are listed by discovery', async ({ dir }) => {
      const list = await cli(dir, ['list', 'e2e'])
      // @intendedjs/playwright is not installed in this temp project, so the import fails clearly.
      expect(list.stderr).toContain("failed to load e2e/home.intent.ts: Cannot find package '@intendedjs/playwright'")
    })
})

feature('Living spec', () => {
  intent('spec --format text renders plain text')
    .given(anEmptyProject)
    .and('an intent file', ({ dir }) => writeFileSync(join(dir, 'a.intent.ts'), "import { intent } from 'intended'\nintent('x').given('g', () => {}).then('t', () => {})\n"))
    .when('rendering', async ({ dir }) => ({ out: await cli(dir, ['spec', '--format', 'text']) }))
    .then('it is indented text', ({ out }) => expect(out.stdout).toBe('a.intent.ts\n\n  x\n    given g\n    then t\n'))

  intent('list without --json prints one ID per line')
    .given(anEmptyProject)
    .and('an intent file', ({ dir }) => writeFileSync(join(dir, 'a.intent.ts'), "import { intent } from 'intended'\nintent('x', { tags: ['t1'] }, () => {})\n"))
    .when('listing', async ({ dir }) => ({ out: await cli(dir, ['list']) }))
    .then('ID and tags', ({ out }) => expect(out.stdout).toBe('a.intent.ts::x  [t1]\n'))
})

intent('a project with no intent files exits 3 with a clear message')
  .given(anEmptyProject)
  .when('running', async ({ dir }) => ({ run: await runEvents(dir) }))
  .then('exit 3', ({ run }) => expect(run.code).toBe(3))
  .and('the message says where it looked', ({ run, dir }) => expect(run.events[0]).toMatchObject({ type: 'run:error', message: `no intent files found under ${dir}` }))
