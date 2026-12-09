// Runs inside VS Code for the "no Node on PATH" intent: discovery, then one run, written to INTENDED_VSCODE_OUT.
import { writeFileSync } from 'node:fs'
import * as vscode from 'vscode'
import type { Api, RunSummary } from '../src/extension.ts'

export async function run(): Promise<void> {
  const out: { error?: string; files: string[]; trace: string[]; run?: RunSummary } = { files: [], trace: [] }
  let api: Api | undefined
  try {
    api = await vscode.extensions.getExtension<Api>('intendedjs.intended-vscode')!.activate()
    await api.ready
    api.controller.items.forEach((item) => void out.files.push(item.id))
    out.files.sort()
    const a = api
    const finished = new Promise<RunSummary>((resolve) => {
      const sub = a.onDidFinishRun((s) => {
        sub.dispose()
        resolve(s)
      })
    })
    await a.runProfile.runHandler(new vscode.TestRunRequest(), new vscode.CancellationTokenSource().token)
    out.run = await finished
  } catch (err) {
    out.error = err instanceof Error ? err.stack : String(err)
  }
  out.trace = api?.trace ?? []
  writeFileSync(process.env.INTENDED_VSCODE_OUT!, JSON.stringify(out, null, 2))
}
