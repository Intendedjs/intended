// VS Code's Testing view for Intended: discovery through `intended list --json`, runs through the NDJSON event
// stream, debugging through VS Code's Node debugger, coverage from LCOV. All logic that does not need VS Code
// lives in model.ts.
/// <reference types="vscode" />
import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import * as vscode from 'vscode'
import type { IntentMeta, RunEvent } from 'intended'
import { buildTree, groupResults, intentIds, ndjsonParser, parseLcov, Results, toUpdates, type Loc, type Message, type Node, type Outcome, type Update } from './model.ts'
import { registerExplorer, type ExplorerApi } from './explorer.ts'
import { registerPro, type Pro } from './pro.ts'
import { activateProFeatures } from './pro-features.ts'
import type { ExplorerProject } from './explorer.ts'

type Kind = 'run' | 'debug' | 'coverage' | 'update'

/** What a finished run reported, per tree node. Returned from `activate` for the extension's own end-to-end tests. */
export interface RunSummary {
  kind: Kind
  results: Record<string, Outcome>
  messages: Record<string, Message[]>
  output: string
  coverage: Array<{ file: string; covered: number; total: number }>
  /** Set when the run itself failed (the CLI could not start, a bug in the extension). */
  error?: string
  /** One rerun of a continuous run (Run profile with continuous run on). */
  continuous?: boolean
}

export interface Api {
  /** Settles when the first discovery of every workspace folder finished. */
  ready: Promise<void>
  controller: vscode.TestController
  onDidFinishRun: vscode.Event<RunSummary>
  /** Raw events for companion integrations, with the workspace that produced them. */
  onDidRunEvent: vscode.Event<{ project: ExplorerProject; event: RunEvent }>
  /** The default Run profile, which supports continuous run. */
  runProfile: vscode.TestRunProfile
  /** What the extension did, newest last (also in the Intended output channel). */
  trace: string[]
  /** The Intended explorer's views. */
  explorer: ExplorerApi
  /** Intended Pro: the license and the gate Pro features call. */
  pro: Pro
  /** What the Pro features returned; undefined in builds without them. */
  proFeatures: unknown
}

/** The test output terminal needs CRLF line endings. */
const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')

const INTENT_GLOB = '**/*.intent.{ts,mts,cts,js,mjs,cjs,tsx,jsx}'

class Project {
  readonly items = new Map<string, { item: vscode.TestItem; node: Node }>()
  /** What the last discovery found, and the final result of each intent in the runs since. */
  intents: IntentMeta[] = []
  readonly results = new Results()
  readonly folder: vscode.WorkspaceFolder
  readonly cli: string
  constructor(folder: vscode.WorkspaceFolder, cli: string) {
    this.folder = folder
    this.cli = cli
  }
  get root() {
    return this.folder.uri.fsPath
  }
  get name() {
    return this.folder.name
  }
  uri(file: string) {
    return vscode.Uri.file(resolve(this.root, file))
  }
  location(loc: Loc) {
    return new vscode.Location(this.uri(loc.file), new vscode.Position(loc.line - 1, loc.column - 1))
  }
}

/** The CLI of the `intended` package installed in `root`, or undefined. */
function findCli(root: string): string | undefined {
  try {
    const pkgPath = createRequire(join(root, 'package.json')).resolve('intended/package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: string | Record<string, string> }
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.intended
    return bin ? resolve(dirname(pkgPath), bin) : undefined
  } catch {
    return undefined
  }
}

const isExecutable = (file: string) => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * Node on VS Code's PATH, else the one the user's login shell finds. Opened from the Dock, VS Code only has the shell's
 * PATH when it managed to read it at startup; when it did not, Node from nvm, Homebrew, fnm or Volta is missing.
 */
async function findNode(): Promise<string | undefined> {
  const exe = process.platform === 'win32' ? 'node.exe' : 'node'
  for (const dir of (process.env.PATH ?? '').split(delimiter)) if (dir && isExecutable(join(dir, exe))) return join(dir, exe)
  if (process.platform === 'win32') return undefined
  const shell = process.env.SHELL || userInfo().shell || '/bin/sh'
  // Interactive and login, as in a terminal: nvm and friends hook into the shell's rc files.
  return new Promise((done) =>
    execFile(shell, ['-ilc', 'command -v node'], { timeout: 10_000 }, (_err, stdout) =>
      // rc files may print their own lines; the path is the last absolute one.
      done(String(stdout ?? '').split('\n').map((l) => l.trim()).reverse().find((l) => isAbsolute(l) && isExecutable(l))),
    ),
  )
}
let found: Promise<string | undefined> | undefined

/** The Node.js that runs Intended: `intended.nodePath`, else what `findNode` finds (looked up once per session). */
async function nodePath(): Promise<string> {
  const configured = vscode.workspace.getConfiguration('intended').get<string>('nodePath')
  if (configured) return configured
  found ??= findNode()
  return (await found) ?? 'node'
}

/**
 * The environment for the CLI. The editor is never CI: `.only` must work and snapshots may be written. Node's folder
 * goes first on PATH, so tests that start `node` or `npx` themselves find the same one.
 */
const childEnv = (node: string) => ({ ...process.env, ...(isAbsolute(node) ? { PATH: [dirname(node), process.env.PATH].filter(Boolean).join(delimiter) } : {}), CI: '', FORCE_COLOR: '0', NO_COLOR: '1' })

/** Runs the CLI (no shell: arguments go straight to the process) and collects its output. */
async function runCli(project: Project, args: string[], token?: vscode.CancellationToken, onStdout?: (s: string) => void, onStderr?: (s: string) => void) {
  const node = await nodePath()
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, fail) => {
    const child = spawn(node, [project.cli, ...args], { cwd: project.root, env: childEnv(node) })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => {
      stdout += s
      onStdout?.(s)
    })
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      stderr += s
      onStderr?.(s)
    })
    child.on('error', fail)
    child.on('close', (code) => done({ code, stdout, stderr }))
    token?.onCancellationRequested(() => child.kill())
  })
}

export function activate(context: vscode.ExtensionContext): Api {
  const controller = vscode.tests.createTestController('intended', 'Intended')
  const finished = new vscode.EventEmitter<RunSummary>()
  const channel = vscode.window.createOutputChannel('Intended', { log: true })
  const trace: string[] = []
  const log = {
    info: (m: string) => (trace.push(m), channel.info(m)),
    error: (m: string) => (trace.push(`error: ${m}`), channel.error(m)),
  }
  context.subscriptions.push(controller, finished, channel)
  const projects = new Map<string, Project>()
  // Which project and tree node each item stands for. Not encoded in item IDs: VS Code reserves characters in those.
  const owners = new WeakMap<vscode.TestItem, { project: Project; entry?: { item: vscode.TestItem; node: Node } }>()
  let warnedNode = false
  // Explorer refreshes, batched: a run reports many results in a burst.
  const explorerChanged = new vscode.EventEmitter<void>()
  const runEvents = new vscode.EventEmitter<{ project: ExplorerProject; event: RunEvent }>()
  context.subscriptions.push(runEvents)
  let pending: NodeJS.Timeout | undefined
  const explorerUpdate = () => (pending ??= setTimeout(() => ((pending = undefined), explorerChanged.fire()), 100))
  context.subscriptions.push(explorerChanged, { dispose: () => clearTimeout(pending) })
  /** Every event of a run: the Testing view's updates, and the explorer's results. */
  const consumer = (project: Project, apply: (u: Update) => void) =>
    ndjsonParser((e) => {
      toUpdates(e).forEach(apply)
      if (project.results.add(e)) explorerUpdate()
      runEvents.fire({ project, event: e })
    })
  void nodePath().then((node) => log.info(`Node.js: ${node}`))

  async function discover(project: Project) {
    let res: Awaited<ReturnType<typeof runCli>>
    try {
      res = await runCli(project, ['list', '--json'])
    } catch (err) {
      const node = await nodePath()
      log.error(`could not start ${node}: ${(err as Error).message}`)
      if (!warnedNode) {
        warnedNode = true
        const where = node === 'node' ? 'Node.js was not found on PATH or by your login shell' : `"${node}" could not be started`
        void vscode.window.showWarningMessage(`Intended: ${where}. Set intended.nodePath to Node.js 22.18 or newer.`)
      }
      return
    }
    let listed: { intents: IntentMeta[]; errors?: Array<{ file: string; message: string }> }
    try {
      listed = JSON.parse(res.stdout) as typeof listed
    } catch {
      log.error(`intended list failed in ${project.root}:\n${res.stderr}`)
      return
    }
    project.items.clear()
    project.intents = listed.intents
    explorerUpdate()
    const make = (node: Node): vscode.TestItem => {
      const item = controller.createTestItem(node.id, node.label, project.uri(node.file))
      if (node.loc) item.range = new vscode.Range(node.loc.line - 1, node.loc.column - 1, node.loc.line - 1, node.loc.column - 1)
      if (node.error) item.error = node.error
      item.tags = node.tags.map((t) => new vscode.TestTag(t))
      item.children.replace(node.children.map(make))
      project.items.set(node.id, { item, node })
      owners.set(item, { project, entry: { item, node } })
      return item
    }
    // A file that fails to load still shows up, with its error, so the problem is visible in the tree.
    const files = buildTree(listed.intents, listed.errors).map(make)
    if (vscode.workspace.workspaceFolders!.length === 1) controller.items.replace(files)
    else {
      const folderItem = controller.createTestItem(project.root, project.folder.name, project.folder.uri)
      owners.set(folderItem, { project })
      folderItem.children.replace(files)
      controller.items.add(folderItem)
    }
  }

  async function discoverAll() {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const cli = findCli(folder.uri.fsPath)
      if (!cli) continue
      const project = projects.get(folder.uri.fsPath) ?? new Project(folder, cli)
      projects.set(folder.uri.fsPath, project)
      await discover(project)
    }
  }

  /** What a request runs, per project: the intent IDs to enqueue and the CLI arguments that select them. */
  function selection(request: vscode.TestRunRequest) {
    const excluded = new Set(intentIds((request.exclude ?? []).flatMap((i) => owners.get(i)?.entry?.node ?? [])))
    // Group the request by project. No `include` means everything.
    const plan = new Map<Project, Node[] | 'all'>()
    if (!request.include) for (const p of projects.values()) plan.set(p, 'all')
    for (const item of request.include ?? []) {
      const found = owners.get(item)
      if (!found) continue
      if (!found.entry) plan.set(found.project, 'all')
      else if (plan.get(found.project) !== 'all') plan.set(found.project, [...((plan.get(found.project) as Node[] | undefined) ?? []), found.entry.node])
    }
    return [...plan].flatMap(([project, nodes]) => {
      const allIds = intentIds([...project.items.values()].filter((e) => e.node.kind === 'file').map((e) => e.node))
      const ids = (nodes === 'all' ? allIds : intentIds(nodes)).filter((id) => !excluded.has(id))
      // ponytail: one --id per intent; a filter by file or tag would keep very large selections under OS command-line limits.
      const select = nodes === 'all' && !excluded.size ? [] : ids.flatMap((id) => ['--id', id])
      return ids.length ? [{ project, ids, select }] : []
    })
  }

  async function runHandler(kind: Kind, request: vscode.TestRunRequest, token: vscode.CancellationToken) {
    if (request.continuous) return continuous(request, token)
    log.info(`${kind} requested: ${request.include?.map((i) => i.id).join(', ') ?? 'everything'}`)
    const run = controller.createTestRun(request, undefined, kind !== 'debug')
    const summary: RunSummary = { kind, results: {}, messages: {}, output: '', coverage: [] }
    try {
      for (const { project, ids, select } of selection(request)) {
        if (token.isCancellationRequested) break
        for (const id of ids) {
          const entry = project.items.get(id)
          if (!entry) continue
          run.enqueued(entry.item)
          entry.item.children.forEach((c) => run.enqueued(c))
        }
        const args = [...select, ...(kind === 'coverage' ? ['--coverage'] : []), ...(kind === 'update' ? ['-u'] : [])]
        const apply = applier(project, run, summary)
        const parse = consumer(project, apply)
        log.info(`intended ${args.join(' ') || '(all intents)'} (${kind})`)
        if (kind === 'debug') await debug(project, args, parse, token)
        else {
          const res = await runCli(project, [...args, '--reporter', 'ndjson'], token, parse)
          log.info(`intended exited with ${res.code}`)
          if (res.stderr.trim()) {
            // Coverage tables and warnings go to stderr while NDJSON owns stdout.
            run.appendOutput(crlf(res.stderr))
            summary.output += res.stderr
          }
        }
        if (kind === 'coverage') addCoverage(project, run, summary)
      }
    } catch (err) {
      // Never leave a run spinning: show what went wrong and end it.
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err)
      summary.error = message
      log.error(message)
      run.appendOutput(crlf(`Intended: ${message}\n`))
    } finally {
      run.end()
      finished.fire(summary)
    }
  }

  /**
   * Continuous run: `intended --watch` for the selection, until turned off. The CLI reruns the intent files a change
   * affects; each rerun (run:start to run:end) becomes its own test run, so results update as you save.
   */
  async function continuous(request: vscode.TestRunRequest, token: vscode.CancellationToken) {
    log.info(`continuous run requested: ${request.include?.map((i) => i.id).join(', ') ?? 'everything'}`)
    await Promise.all(
      selection(request).map(async ({ project, select }) => {
        let batch: { run: vscode.TestRun; summary: RunSummary; apply: (u: Update) => void } | undefined
        const parse = ndjsonParser((e) => {
          // A rerun opens with run:start (or run:error, when it cannot start) and always closes with run:end.
          if (!batch) {
            const run = controller.createTestRun(new vscode.TestRunRequest(request.include, request.exclude, request.profile, true))
            const summary: RunSummary = { kind: 'run', continuous: true, results: {}, messages: {}, output: '', coverage: [] }
            batch = { run, summary, apply: applier(project, run, summary) }
          }
          const { run, summary, apply } = batch
          toUpdates(e).forEach(apply)
          if (project.results.add(e)) explorerUpdate()
          runEvents.fire({ project, event: e })
          if (e.type !== 'run:end') return
          run.end()
          finished.fire(summary)
          batch = undefined
        })
        const args = [...select, '--watch', '--reporter', 'ndjson']
        log.info(`intended ${args.join(' ')} (continuous)`)
        try {
          // Watch status ("changed x: rerunning 1 file(s)") arrives on stderr while NDJSON owns stdout.
          const res = await runCli(project, args, token, parse, (text) => text.trim() && log.info(text.trim()))
          log.info(`continuous run stopped (exit ${res.code})`)
        } catch (err) {
          log.error(`continuous run failed: ${err instanceof Error ? err.message : String(err)}`)
        } finally {
          // Turned off mid-rerun: close it rather than leave it spinning.
          batch?.run.end()
        }
      }),
    )
  }

  /** Applies each update to the run, then the step group outcomes it completes. */
  function applier(project: Project, run: vscode.TestRun, summary: RunSummary) {
    const groups = groupResults([...project.items.values()].map((e) => e.node))
    return (u: Update) => {
      applyUpdate(project, run, summary, u)
      for (const g of groups(u)) applyUpdate(project, run, summary, g)
    }
  }

  function applyUpdate(project: Project, run: vscode.TestRun, summary: RunSummary, u: Update) {
    const entry = 'id' in u && u.id !== undefined ? project.items.get(u.id) : undefined
    switch (u.type) {
      case 'started':
        if (entry) run.started(entry.item)
        return
      case 'output': {
        summary.output += u.text
        const loc = entry?.node.loc
        run.appendOutput(crlf(u.text), loc ? project.location(loc) : undefined, entry?.item)
        return
      }
      case 'error': {
        summary.output += `${u.message}\n`
        run.appendOutput(crlf(`${u.message}\n`))
        const file = u.file ? project.items.get(u.file) : undefined
        if (file) run.errored(file.item, new vscode.TestMessage(u.message))
        return
      }
      case 'result': {
        if (!entry) return
        summary.results[u.id] = u.outcome
        summary.messages[u.id] = u.messages
        const messages = u.messages.map((m) => {
          const msg = m.expected !== undefined && m.actual !== undefined ? vscode.TestMessage.diff(m.message, m.expected, m.actual) : new vscode.TestMessage(m.message)
          const loc = m.loc ?? entry.node.loc
          if (loc) msg.location = project.location(loc)
          return msg
        })
        if (u.outcome === 'passed') run.passed(entry.item, u.durationMs)
        else if (u.outcome === 'skipped') run.skipped(entry.item)
        else if (u.outcome === 'failed') run.failed(entry.item, messages, u.durationMs)
        else run.errored(entry.item, messages, u.durationMs)
      }
    }
  }

  /** Runs under VS Code's Node debugger. `--inspect` makes the run serial with timeouts off; events stream through a file. */
  async function debug(project: Project, args: string[], parse: (chunk: string) => void, token: vscode.CancellationToken) {
    const dir = mkdtempSync(join(tmpdir(), 'intended-vscode-'))
    const events = join(dir, 'events.ndjson')
    const name = `Intended: ${dir.slice(-6)}`
    let offset = 0
    const drain = () => {
      if (!existsSync(events)) return
      const fd = openSync(events, 'r')
      try {
        const buf = Buffer.alloc(64 * 1024)
        for (let n; (n = readSync(fd, buf, 0, buf.length, offset)) > 0; offset += n) parse(buf.toString('utf8', 0, n))
      } finally {
        closeSync(fd)
      }
    }
    let session: vscode.DebugSession | undefined
    const begun = vscode.debug.onDidStartDebugSession((s) => {
      if (s.name === name) session = s
    })
    const ended = new Promise<void>((done) => {
      const sub = vscode.debug.onDidTerminateDebugSession((s) => {
        if (s.name !== name) return
        sub.dispose()
        done()
      })
    })
    const node = await nodePath()
    const started = await vscode.debug.startDebugging(project.folder, {
      type: 'node',
      request: 'launch',
      name,
      runtimeExecutable: node,
      program: project.cli,
      args: [...args, '--inspect', '--reporter', 'compact', '--reporter', `ndjson=${events}`],
      cwd: project.root,
      env: childEnv(node),
      console: 'internalConsole',
      autoAttachChildProcesses: true,
      skipFiles: ['<node_internals>/**'],
    })
    begun.dispose()
    if (!started) {
      rmSync(dir, { recursive: true, force: true })
      return
    }
    // Only our session: the user may be debugging something else.
    const stop = token.onCancellationRequested(() => void (session && vscode.debug.stopDebugging(session)))
    const timer = setInterval(drain, 200)
    await ended
    clearInterval(timer)
    stop.dispose()
    drain()
    rmSync(dir, { recursive: true, force: true })
  }

  const coverageDetails = new WeakMap<vscode.FileCoverage, vscode.FileCoverageDetail[]>()

  function addCoverage(project: Project, run: vscode.TestRun, summary: RunSummary) {
    const lcov = join(project.root, '.intended', 'coverage', 'lcov.info')
    if (!existsSync(lcov)) return
    for (const f of parseLcov(readFileSync(lcov, 'utf8'))) {
      // Not Map.groupBy: VS Code releases before 1.101 run extensions on Node 20.
      const branchesAt = new Map<number, typeof f.branches>()
      for (const b of f.branches) branchesAt.set(b.line, [...(branchesAt.get(b.line) ?? []), b])
      const details: vscode.FileCoverageDetail[] = [
        ...f.lines.map(
          (l) =>
            new vscode.StatementCoverage(
              l.count,
              new vscode.Position(l.line - 1, 0),
              (branchesAt.get(l.line) ?? []).map((b) => new vscode.BranchCoverage(b.count, new vscode.Position(b.line - 1, 0))),
            ),
        ),
        ...f.functions.map((fn) => new vscode.DeclarationCoverage(fn.name, fn.count, new vscode.Position(fn.line - 1, 0))),
      ]
      const coverage = vscode.FileCoverage.fromDetails(vscode.Uri.file(resolve(project.root, f.file)), details)
      coverageDetails.set(coverage, details)
      run.addCoverage(coverage)
      summary.coverage.push({ file: f.file, covered: f.lines.filter((l) => l.count > 0).length, total: f.lines.length })
    }
  }

  const profile = (label: string, kind: vscode.TestRunProfileKind, k: Kind, isDefault: boolean) =>
    controller.createRunProfile(label, kind, (request, token) => runHandler(k, request, token), isDefault)
  const runProfile = profile('Run', vscode.TestRunProfileKind.Run, 'run', true)
  // The "continuous run" toggle: rerun on save through `intended --watch`.
  runProfile.supportsContinuousRun = true
  profile('Run and update snapshots', vscode.TestRunProfileKind.Run, 'update', false)
  const debugProfile = profile('Debug', vscode.TestRunProfileKind.Debug, 'debug', true)
  profile('Coverage', vscode.TestRunProfileKind.Coverage, 'coverage', true).loadDetailedCoverage = async (_run, coverage) =>
    coverageDetails.get(coverage) ?? []
  controller.refreshHandler = () => discoverAll()

  // Rediscover when intent files or the config change, debounced across a burst of saves.
  let timer: NodeJS.Timeout | undefined
  const changed = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void discoverAll(), 300)
  }
  for (const glob of [INTENT_GLOB, '**/intended.config.{ts,mts,js,mjs}']) {
    const watcher = vscode.workspace.createFileSystemWatcher(glob)
    watcher.onDidChange(changed)
    watcher.onDidCreate(changed)
    watcher.onDidDelete(changed)
    context.subscriptions.push(watcher)
  }
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(changed), { dispose: () => clearTimeout(timer) })

  const explorer = registerExplorer(context, {
    projects: () => [...projects.values()],
    async run(kind, project, ids) {
      const p = project as Project
      const items = ids.flatMap((id) => p.items.get(id)?.item ?? [])
      if (items.length) await runHandler(kind, new vscode.TestRunRequest(items, undefined, kind === 'debug' ? debugProfile : runProfile), new vscode.CancellationTokenSource().token)
    },
    refresh: () => discoverAll(),
    onDidChange: explorerChanged.event,
  })

  const pro = registerPro(context, log.info)
  const proFeatures = activateProFeatures({ context, pro, log: log.info, projects: () => [...projects.values()], node: nodePath, onDidRunEvent: runEvents.event })

  return { ready: discoverAll(), controller, onDidFinishRun: finished.event, onDidRunEvent: runEvents.event, runProfile, trace, explorer, pro, proFeatures }
}

export function deactivate() {}
