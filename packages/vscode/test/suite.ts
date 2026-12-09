// Runs inside a real VS Code (see vscode.intent.ts). It drives the extension through VS Code's own commands and
// records what it sees; the assertions live in vscode.intent.ts, where failures get Intended's diffs.
/// <reference types="vscode" />
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vscode from 'vscode'
import type { Api, RunSummary } from '../src/extension.ts'
import type { Element, Tree } from '../src/explorer.ts'

type Seen = { id: string; label: string; file?: string; line?: number; error?: string; children?: Seen[] }

/** The tree as VS Code holds it. `file` is set where an item opens another file than its parent (shared code). */
const tree = (items: vscode.TestItemCollection, parentFile?: string): Seen[] => {
  const out: Seen[] = []
  items.forEach((i) => {
    const file = i.uri ? vscode.workspace.asRelativePath(i.uri, false) : undefined
    const children = tree(i.children, file)
    out.push({
      id: i.id,
      label: i.label,
      ...(parentFile && file !== parentFile ? { file } : {}),
      ...(i.range ? { line: i.range.start.line + 1 } : {}),
      ...(typeof i.error === 'string' ? { error: i.error } : {}),
      ...(children.length ? { children } : {}),
    })
  })
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/** An explorer tree as its view shows it: label, description and icon (a status once results are in). */
const explorerTree = (t: Tree, parent?: Element): unknown[] =>
  t.getChildren(parent).map((e) => {
    const item = t.getTreeItem(e)
    const children = explorerTree(t, e)
    return { label: item.label, ...(item.description ? { description: item.description } : {}), icon: (item.iconPath as vscode.ThemeIcon).id, ...(children.length ? { children } : {}) }
  })

const waitFor = async <T>(what: string, check: () => T | undefined, ms = 20_000): Promise<T> => {
  for (const until = Date.now() + ms; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const v = check()
    if (v) return v
  }
  throw new Error(`timed out waiting for ${what}`)
}

export async function run(): Promise<void> {
  const out: Record<string, unknown> = {}
  // Written after every phase, so a hang or crash still shows how far the suite got.
  let api: Api | undefined
  const save = (phase: string) => {
    out.phase = phase
    if (api) out.trace = api.trace
    writeFileSync(process.env.INTENDED_VSCODE_OUT!, JSON.stringify(out, null, 2))
  }
  try {
    save('activating')
    const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath
    const ext = vscode.extensions.getExtension<Api>('intendedjs.intended-vscode')!
    out.activatedByWorkspace = await waitFor('activation', () => ext.isActive || undefined).catch(() => false)
    api = await ext.activate()
    await api.ready
    out.tree = tree(api.controller.items)
    const a = api

    const next = () =>
      new Promise<RunSummary>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no run finished within 60s (phase: ${String(out.phase)})`)), 60_000)
        const sub = a.onDidFinishRun((s) => {
          clearTimeout(timer)
          sub.dispose()
          resolve(s)
        })
      })
    // As a user would: VS Code only syncs test items to the UI once something shows them.
    await vscode.commands.executeCommand('workbench.view.testing.focus')
    /** Runs a Testing command, repeating it until the extension received the request (the UI syncs items asynchronously). */
    const trigger = async (command: string, kind: string) => {
      const seen = a.trace.length
      for (let i = 0; i < 30; i++) {
        await vscode.commands.executeCommand(command)
        const asked = await waitFor(`${kind} request`, () => a.trace.slice(seen).some((l) => l.startsWith(`${kind} requested`)) || undefined, 1000).catch(() => false)
        if (asked) return
      }
      throw new Error(`${command} never reached the extension`)
    }
    save('running')
    let done = next()
    await trigger('testing.runAll', 'run')
    out.run = await done

    save('explorer')
    // The Intended container opens with its views; the trees and the Inspector reflect the run.
    await vscode.commands.executeCommand('workbench.view.extension.intended')
    await vscode.commands.executeCommand('intended.inspector.focus')
    out.explorer = { features: explorerTree(a.explorer.features), steps: explorerTree(a.explorer.steps), latestFailure: a.explorer.inspector() }
    // Run a feature from the explorer, as its inline Run button does.
    const cartFeature = a.explorer.features.getChildren().find((e) => e.node.label === 'Cart')!
    done = next()
    await vscode.commands.executeCommand('intended.explorer.run', cartFeature)
    out.explorerRun = await done
    // Selecting an intent shows it; the Inspector's title button goes back to the latest failure.
    const totals = cartFeature.node.children.find((n) => n.label === 'totals add up')!
    a.explorer.inspect(cartFeature.project, totals.intentId!)
    out.inspected = a.explorer.inspector()
    await vscode.commands.executeCommand('intended.explorer.showLatestFailure')
    out.backToFailure = a.explorer.inspector()

    save('coverage')
    done = next()
    await trigger('testing.coverageAll', 'coverage')
    out.coverage = await done

    // Debug with a breakpoint inside a then step; record where VS Code stops, then continue.
    const stops: Array<{ file: string; line: number }> = []
    const tracker = vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => ({
        onDidSendMessage: async (m: { type: string; event?: string; body?: { threadId?: number } }) => {
          if (m.type !== 'event' || m.event !== 'stopped' || m.body?.threadId === undefined) return
          const threadId = m.body.threadId
          const trace = (await session.customRequest('stackTrace', { threadId, levels: 1 })) as { stackFrames: Array<{ line: number; source?: { path?: string } }> }
          const top = trace.stackFrames[0]
          if (top?.source?.path) stops.push({ file: top.source.path.slice(root.length + 1).replaceAll('\\', '/'), line: top.line })
          await session.customRequest('continue', { threadId })
        },
      }),
    })
    const cart = vscode.Uri.file(join(root, 'cart.intent.ts'))
    vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(cart, new vscode.Position(7, 0)))])
    save('debugging')
    done = next()
    await trigger('testing.debugAll', 'debug')
    out.debug = await done
    out.stops = stops
    tracker.dispose()
    vscode.debug.removeBreakpoints(vscode.debug.breakpoints)

    save('pro')
    // Keys go in as the Enter License Key command takes them; an expired one changes nothing.
    await a.pro.ready
    const brief = () => (a.pro.license ? { name: a.pro.license.name, seats: a.pro.license.seats, plan: a.pro.license.plan } : null)
    const pro: Record<string, unknown> = { before: brief() }
    await vscode.commands.executeCommand('intended.pro.enterLicense', process.env.INTENDED_TEST_LICENSE_EXPIRED)
    pro.expired = brief()
    await vscode.commands.executeCommand('intended.pro.enterLicense', process.env.INTENDED_TEST_LICENSE)
    pro.entered = brief()
    pro.allowed = await a.pro.require('Run history')
    await vscode.commands.executeCommand('intended.pro.removeLicense')
    pro.removed = brief()
    out.pro = pro

    save('folder')
    // Running a folder item (the run button on `auth`) runs the intents under it.
    done = next()
    await a.runProfile.runHandler(new vscode.TestRunRequest([a.controller.items.get('auth')!]), new vscode.CancellationTokenSource().token)
    out.folderRun = await done

    save('rediscovery')
    // A new intent file shows up without a manual refresh.
    writeFileSync(join(root, 'added.intent.ts'), "import { intent } from 'intended'\nintent('added later', () => {})\n")
    out.rediscovered = await waitFor('the new file in the tree', () => tree(a.controller.items).find((i) => i.id === 'added.intent.ts'))

    save('continuous')
    // The Run profile's continuous toggle calls its handler with a continuous request, as here.
    out.continuousSupported = a.runProfile.supportsContinuousRun
    const continuous = new vscode.CancellationTokenSource()
    done = next()
    const watching = a.runProfile.runHandler(new vscode.TestRunRequest(undefined, undefined, a.runProfile, true), continuous.token)
    out.continuousFirst = await done
    // Fix the failing intent. File watchers can miss an edit made the instant they start, so keep saving until a rerun lands.
    const cartFile = join(root, 'cart.intent.ts')
    const fixed = readFileSync(cartFile, 'utf8').replace('toBe(9)', 'toBe(10)')
    let saves = 0
    done = next()
    const resave = setInterval(() => writeFileSync(cartFile, `${fixed}// save ${++saves}\n`), 1_000)
    out.continuousRerun = await done.finally(() => clearInterval(resave))
    continuous.cancel()
    await watching
    out.continuousStopped = a.trace.some((line) => line.startsWith('continuous run stopped'))
  } catch (err) {
    out.error = err instanceof Error ? err.stack : String(err)
  }
  save('done')
}
