// Runs the checked-in example through the real extension, then records the views a user sees.
/// <reference types="vscode" />
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import * as vscode from 'vscode'
import type { Api, RunSummary } from '../src/extension.ts'

export async function run(): Promise<void> {
  const api = await vscode.extensions.getExtension<Api>('intendedjs.intended-vscode')!.activate()
  await api.ready
  const bridge = await vscode.extensions.getExtension<{ lastUpload(): Promise<unknown> }>('intendedjs.vscode-demo-cloud')?.activate()
  await vscode.commands.executeCommand('workbench.view.testing.focus')
  const events: string[] = []
  const subscription = api.onDidRunEvent(({ event }) => events.push(event.type))
  const finished = new Promise<RunSummary>((resolve, reject) => {
    const timer = setTimeout(() => { sub.dispose(); reject(new Error('example run did not finish')) }, 60_000)
    const sub = api.onDidFinishRun(result => { clearTimeout(timer); sub.dispose(); resolve(result) })
  })
  await vscode.commands.executeCommand('intended.explorer.runAll')
  const summary = await finished
  subscription.dispose()
  assert.equal(events[0], 'run:start')
  assert.equal(events.at(-1), 'run:end')
  assert.equal(events.filter(type => type === 'intent:end').length, 4)
  assert.equal(summary.error, undefined)
  const feature = api.explorer.features.getChildren().find(item => item.node.label === 'Shopping cart')!
  assert(feature)
  const intents = api.explorer.features.getChildren(feature)
  assert.equal(intents.length, 4)
  for (const item of intents) assert.equal(summary.results[item.node.id], 'passed')
  const selected = intents.find(item => item.node.label === 'adds item prices')!
  api.explorer.inspect(selected.project, selected.node.id)
  await vscode.commands.executeCommand('workbench.view.extension.intended')
  await vscode.commands.executeCommand('intended.inspector.focus')
  const inspector = api.explorer.inspector()
  assert(inspector.includes('passed'))
  assert(inspector.includes('1550'))
  assert(inspector.includes('class="time"'))
  writeFileSync(process.env.INTENDED_VSCODE_OUT!, JSON.stringify({ summary, inspector, count: intents.length, upload: await bridge?.lastUpload() }))
}
