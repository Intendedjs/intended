import { execFileSync, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { intent, expect, feature, step, type RunEvent } from 'intended'
import { aProject, CLI, runEvents, tempProject } from './helpers.ts'

const ran = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'intent:end' && e.final ? [e.title] : [])).sort()

/** A git repo with two intent files: one importing a helper, one standalone. */
const aGitProject = step('a committed git project with two intent files', (_, t) => {
  const dir = tempProject(t)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n.intended\n')
  writeFileSync(join(dir, 'math.ts'), 'export const add = (a: number, b: number) => a + b\n')
  writeFileSync(join(dir, 'math.intent.ts'), "import { intent, expect } from 'intended'\nimport { add } from './math.ts'\nintent('adds', () => expect(add(1, 2)).toBe(3))\n")
  writeFileSync(join(dir, 'other.intent.ts'), "import { intent } from 'intended'\nintent('other', () => {})\n")
  git('init', '-q')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
  return { dir }
})

feature('--changed', () => {
  intent('a clean tree runs nothing')
    .given(aGitProject)
    .when('running --changed', async ({ dir }) => ({ run: await runEvents(dir, ['--changed']) }))
    .then('nothing matched', ({ run }) => expect(run.code).toBe(3))

  intent('changing a helper reruns the intent files that import it')
    .given(aGitProject)
    .when('editing math.ts', ({ dir }) => writeFileSync(join(dir, 'math.ts'), 'export const add = (a: number, b: number) => a + b // edited\n'))
    .and('running --changed', async ({ dir }) => ({ run: await runEvents(dir, ['--changed']) }))
    .then('only math.intent.ts ran', ({ run }) => expect(ran(run.events)).toEqual(['adds']))

  intent('a new untracked intent file counts as changed')
    .given(aGitProject)
    .when('adding a file', ({ dir }) => writeFileSync(join(dir, 'new.intent.ts'), "import { intent } from 'intended'\nintent('brand new', () => {})\n"))
    .and('running --changed', async ({ dir }) => ({ run: await runEvents(dir, ['--changed']) }))
    .then('only the new file ran', ({ run }) => expect(ran(run.events)).toEqual(['brand new']))

  intent('changing an extensionless import target reruns its intent file')
    .given(aGitProject)
    .when('committing an extensionless import, then changing its target', async ({ dir }) => {
      writeFileSync(join(dir, 'intended.config.ts'), 'export default { resolveExtensions: true }\n')
      writeFileSync(join(dir, 'math.intent.ts'), "import { intent, expect } from 'intended'\nimport { add } from './math'\nintent('adds', () => expect(add(1, 2)).toBe(3))\n")
      execFileSync('git', ['add', '.'], { cwd: dir })
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'extensionless'], { cwd: dir })
      writeFileSync(join(dir, 'math.ts'), 'export const add = (a: number, b: number) => a + b // edited\n')
      return { run: await runEvents(dir, ['--changed']) }
    })
    .then('only the importing intent ran and passed', ({ run }) => {
      expect(run.code).toBe(0)
      expect(ran(run.events)).toEqual(['adds'])
    })
})

feature('--watch', () => {
  intent('editing a helper reruns only the affected intents', { timeout: 30_000 })
    .given(aGitProject)
    .when('watching and editing math.ts', async ({ dir }, t) => {
      const child = spawn(process.execPath, [CLI, '--watch', '--reporter', 'compact'], { cwd: dir, env: { ...process.env, CI: '', NO_COLOR: '1' }, signal: t.signal })
      const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
      // Wait for the exit: on Windows a running process keeps its working directory locked, so removing it fails.
      t.cleanup(() => {
        child.kill()
        return exited
      })
      child.on('error', () => {})
      let out = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => (out += d))
      child.stderr.on('data', (d: Buffer) => (stderr += d))
      const waitFor = (text: string, from = 0) =>
        t.waitUntil(() => {
          if (child.exitCode !== null || child.signalCode !== null) throw new Error(`watch process exited: ${stderr}`)
          return out.indexOf(text, from) >= 0
        }, 25_000)
      await waitFor('watching for changes')
      const mark = out.length
      // File watchers can miss an edit made the instant they start; keep saving until the rerun shows.
      const edit = (n: number) => writeFileSync(join(dir, 'math.ts'), `export const add = (a: number, b: number) => a - b // ${n}\n`)
      let n = 0
      edit(n)
      const resave = setInterval(() => edit(++n), 1_000)
      t.cleanup(() => clearInterval(resave))
      await waitFor('1 failed', mark).finally(() => clearInterval(resave))
      return { first: out.slice(0, mark), second: out.slice(mark) }
    })
    .then('the first run covered both files', ({ first }) => expect(first).toContain('✓ 2 passed (2)'))
    .and('the rerun named the change and ran one file', ({ second }) => expect(second).toContain('changed math.ts: rerunning 1 file(s)'))
    .and('the broken intent was reported', ({ second }) => expect(second).toContain('✗ adds'))

  intent('with --reporter ndjson, stdout stays pure NDJSON across reruns, for editors', { timeout: 30_000 })
    .given(aGitProject)
    .when('watching with ndjson and editing math.ts', async ({ dir }, t) => {
      const child = spawn(process.execPath, [CLI, '--watch', '--reporter', 'ndjson'], { cwd: dir, env: { ...process.env, CI: '', NO_COLOR: '1' }, signal: t.signal })
      const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
      t.cleanup(() => {
        child.kill()
        return exited
      })
      child.on('error', () => {})
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d: Buffer) => (stdout += d))
      child.stderr.on('data', (d: Buffer) => (stderr += d))
      const until = (done: () => boolean) => t.waitUntil(() => {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`watch process exited: ${stderr}`)
        return done()
      }, 25_000)
      await until(() => stderr.includes('watching for changes'))
      const edit = (n: number) => writeFileSync(join(dir, 'math.ts'), `export const add = (a: number, b: number) => a - b // ${n}\n`)
      let n = 0
      edit(n)
      const resave = setInterval(() => edit(++n), 1_000)
      t.cleanup(() => clearInterval(resave))
      await until(() => stdout.split('"type":"run:end"').length > 2).finally(() => clearInterval(resave))
      return { lines: stdout.trim().split('\n'), stderr }
    })
    .then('every stdout line is an event', ({ lines }) => expect(lines.every((l) => l.startsWith('{"v":1,"type":'))).toBe(true))
    .and('each rerun is a complete run, from run:start to run:end', ({ lines }) => {
      const types = lines.map((l) => (JSON.parse(l) as { type: string }).type).filter((type) => type === 'run:start' || type === 'run:end')
      expect(types.slice(0, 4)).toEqual(['run:start', 'run:end', 'run:start', 'run:end'])
    })
    .and('the watch status went to stderr', ({ stderr }) => expect(stderr).toContain('changed math.ts: rerunning 1 file(s)'))
})

intent('--inspect debugs in one process with the inspector on and no timeouts')
  .given(aProject('basic'))
  .and('an intent slower than its own and its step timeout', ({ dir }) =>
    writeFileSync(
      join(dir, 'slow.intent.ts'),
      "import { intent } from 'intended'\nconst sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))\nintent('paused at a breakpoint', { timeout: 50 }).when('stepping through', () => sleep(300), { timeout: 50 }).then('done', () => {})\n",
    ),
  )
  .when('running it normally and with --inspect', async ({ dir }) => ({
    normal: await runEvents(dir, ['slow.intent.ts']),
    debug: await runEvents(dir, ['slow.intent.ts', '--inspect']),
  }))
  .then('normally it times out', ({ normal }) => expect(normal.events.at(-1)).toMatchObject({ type: 'run:end', failed: 1 }))
  .and('under --inspect it passes', ({ debug }) => expect(debug.events.at(-1)).toMatchObject({ type: 'run:end', passed: 1, failed: 0 }))
  .and('in a single serial worker', ({ debug }) => expect(debug.events[0]).toMatchObject({ type: 'run:start', workers: 1, isolation: 'serial' }))
  .and("with Node's inspector started in that worker", ({ debug }) => expect(debug.stderr).toMatch(/Debugger listening on ws:|Starting inspector on .* failed/))
