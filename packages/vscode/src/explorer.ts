// The Intended explorer, in its own activity bar container: Features (intents by feature, across files, filterable by
// tag), Steps (each shared `steps()` group and the intents that use it) and the Inspector (the selected intent's last
// result). Runs go through the Testing view's own handlers, so results show in both places.
/// <reference types="vscode" />
import { resolve } from 'node:path'
import * as vscode from 'vscode'
import type { IntentMeta, Status } from 'intended'
import { allTags, featureTree, intentIds, stepsLibrary, withTag, type Loc, type Node, type Results } from './model.ts'
import { inspectorBody, inspectorHtml, type InspectorMessage } from './inspector.ts'

export interface ExplorerProject {
  readonly name: string
  readonly root: string
  readonly intents: IntentMeta[]
  readonly results: Results
}

export interface ExplorerHost {
  projects(): ExplorerProject[]
  /** Runs (or debugs) these intents of a project, as the Testing view would. */
  run(kind: 'run' | 'debug', project: ExplorerProject, intentIds: string[]): Promise<void>
  refresh(): Promise<void>
  /** Fires when discovery or a result changed. */
  onDidChange: vscode.Event<void>
}

export type Element = { project: ExplorerProject; node: Node }

/** What the extension's own end-to-end tests read. */
export interface ExplorerApi {
  features: Tree
  steps: Tree
  /** The Inspector's current page body. */
  inspector(): string
  /** Shows an intent in the Inspector, as selecting it in a tree does. */
  inspect(project: ExplorerProject, intentId: string | undefined): void
}

const ICONS: Record<Status, [string, string]> = {
  passed: ['pass', 'testing.iconPassed'],
  flaky: ['warning', 'testing.iconQueued'],
  failed: ['error', 'testing.iconFailed'],
  timeout: ['error', 'testing.iconFailed'],
  crashed: ['error', 'testing.iconFailed'],
  blocked: ['circle-slash', 'testing.iconSkipped'],
  skipped: ['circle-slash', 'testing.iconSkipped'],
  todo: ['circle-slash', 'testing.iconSkipped'],
}
const IDLE: Record<Node['kind'], string> = { folder: 'root-folder', file: 'file', feature: 'symbol-namespace', group: 'layers', intent: 'circle-large-outline', step: 'circle-small' }

const uri = (project: ExplorerProject, file: string) => vscode.Uri.file(resolve(project.root, file))

export class Tree implements vscode.TreeDataProvider<Element> {
  private readonly changed = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.changed.event
  tag: string | undefined
  private readonly host: ExplorerHost
  private readonly build: (intents: IntentMeta[]) => Node[]
  constructor(host: ExplorerHost, build: (intents: IntentMeta[]) => Node[]) {
    this.host = host
    this.build = build
  }

  refresh() {
    this.changed.fire()
  }

  getChildren(e?: Element): Element[] {
    if (e) return e.node.children.map((node) => ({ project: e.project, node }))
    const roots = (p: ExplorerProject) => (this.tag ? withTag(this.build(p.intents), this.tag) : this.build(p.intents))
    const projects = this.host.projects()
    if (projects.length === 1) return roots(projects[0]!).map((node) => ({ project: projects[0]!, node }))
    // Several workspace folders: one node each, as in the Testing view.
    return projects.map((project) => ({ project, node: { id: '', kind: 'folder', label: project.name, file: '', tags: [], children: roots(project) } }))
  }

  getTreeItem({ project, node }: Element): vscode.TreeItem {
    // Features and groups of the library open; an intent, or one use of a group, opens on request.
    const state = !node.children.length ? vscode.TreeItemCollapsibleState.None : node.intentId ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded
    const item = new vscode.TreeItem(node.label, state)
    item.id = `${project.root}\0${node.id}`
    item.description = node.description ?? (node.kind === 'intent' && node.tags.length ? node.tags.map((t) => `#${t}`).join(' ') : undefined)
    const status = project.results.status(node)
    const [icon, color] = status ? ICONS[status] : [IDLE[node.kind]]
    item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined)
    item.tooltip = status ? `${node.label} (${status})` : node.label
    // Steps run with their intent; everything else runs what is under it.
    item.contextValue = node.kind === 'step' ? 'step' : 'runnable'
    if (node.loc) {
      const at = new vscode.Position(node.loc.line - 1, node.loc.column - 1)
      item.command = { command: 'vscode.open', title: 'Open', arguments: [uri(project, node.loc.file), { selection: new vscode.Range(at, at), preserveFocus: true }] }
    }
    return item
  }

  getParent(): undefined {
    return undefined
  }
}

class Inspector implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined
  private shown: { project: ExplorerProject; intentId: string } | undefined
  private readonly host: ExplorerHost
  constructor(host: ExplorerHost) {
    this.host = host
  }

  /** Shows this intent, or the latest failure when undefined. */
  inspect(project: ExplorerProject | undefined, intentId: string | undefined) {
    this.shown = project && intentId ? { project, intentId } : undefined
    this.render()
  }

  /** The selected intent, else the most recent failure in any project. */
  private target() {
    if (this.shown) return this.shown
    for (const project of this.host.projects()) if (project.results.lastFailure) return { project, intentId: project.results.lastFailure }
    return undefined
  }

  body(): string {
    const t = this.target()
    const intent = t?.project.intents.find((i) => i.id === t.intentId)
    return inspectorBody(intent, intent && t ? t.project.results.intents.get(intent.id) : undefined)
  }

  render() {
    if (!this.view) return
    const nonce = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('')
    this.view.webview.html = inspectorHtml(this.body(), { source: this.view.webview.cspSource, nonce })
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    view.webview.options = { enableScripts: true, localResourceRoots: [] }
    view.webview.onDidReceiveMessage((m: InspectorMessage) => this.handle(m))
    view.onDidChangeVisibility(() => view.visible && this.render())
    view.onDidDispose(() => (this.view = undefined))
    this.render()
  }

  private handle(m: InspectorMessage) {
    const t = this.target()
    if (!t) return
    if (m.type === 'run' || m.type === 'debug') void this.host.run(m.type, t.project, [t.intentId])
    else if (m.type === 'open') void openAt(t.project, m.loc)
    else if (m.type === 'openFile') void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(resolve(t.project.root, m.path)))
  }
}

function openAt(project: ExplorerProject, loc: Loc) {
  const at = new vscode.Position(loc.line - 1, loc.column - 1)
  return vscode.window.showTextDocument(uri(project, loc.file), { selection: new vscode.Range(at, at) })
}

export function registerExplorer(context: vscode.ExtensionContext, host: ExplorerHost): ExplorerApi {
  const features = new Tree(host, featureTree)
  const steps = new Tree(host, stepsLibrary)
  const inspector = new Inspector(host)
  const featuresView = vscode.window.createTreeView('intended.features', { treeDataProvider: features, showCollapseAll: true })
  const stepsView = vscode.window.createTreeView('intended.steps', { treeDataProvider: steps, showCollapseAll: true })

  const select = (e: vscode.TreeViewSelectionChangeEvent<Element>) => {
    const picked = e.selection[0]
    if (picked?.node.intentId) inspector.inspect(picked.project, picked.node.intentId)
  }

  const setTag = (tag: string | undefined) => {
    features.tag = tag
    featuresView.message = tag ? `Intents tagged #${tag}` : undefined
    void vscode.commands.executeCommand('setContext', 'intended.tagFilter', !!tag)
    features.refresh()
  }

  const run = (kind: 'run' | 'debug') => (e?: Element) => {
    // From a view's title bar (no element): everything in every project.
    if (!e) return Promise.all(host.projects().map((p) => host.run(kind, p, p.intents.map((i) => i.id)))).then(() => undefined)
    return host.run(kind, e.project, e.node.intentId ? [e.node.intentId] : intentIds([e.node]))
  }

  context.subscriptions.push(
    featuresView,
    stepsView,
    featuresView.onDidChangeSelection(select),
    stepsView.onDidChangeSelection(select),
    vscode.window.registerWebviewViewProvider('intended.inspector', inspector),
    host.onDidChange(() => {
      features.refresh()
      steps.refresh()
      inspector.render()
    }),
    vscode.commands.registerCommand('intended.explorer.run', run('run')),
    vscode.commands.registerCommand('intended.explorer.debug', run('debug')),
    vscode.commands.registerCommand('intended.explorer.runAll', () => run('run')()),
    vscode.commands.registerCommand('intended.explorer.refresh', () => host.refresh()),
    vscode.commands.registerCommand('intended.explorer.filterByTag', async () => {
      const tags = [...new Set(host.projects().flatMap((p) => allTags(p.intents)))].sort()
      if (!tags.length) return void vscode.window.showInformationMessage('Intended: no intent has a tag yet. Add one with intent(title, { tags: [...] }).')
      const tag = await vscode.window.showQuickPick(tags.map((t) => `#${t}`), { placeHolder: 'Show only intents with this tag' })
      if (tag) setTag(tag.slice(1))
    }),
    vscode.commands.registerCommand('intended.explorer.clearTagFilter', () => setTag(undefined)),
    vscode.commands.registerCommand('intended.explorer.showLatestFailure', () => inspector.inspect(undefined, undefined)),
  )
  return { features, steps, inspector: () => inspector.body(), inspect: (project, id) => inspector.inspect(project, id) }
}
