// Demo-only adapter: the public extension supplies events; the private uploader supplies Cloud transport.
const vscode = require('vscode')
const { mkdirSync, writeFileSync, existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { execFile } = require('node:child_process')

exports.activate = async function (context) {
  const api = await vscode.extensions.getExtension('intendedjs.intended-vscode').activate()
  const output = vscode.window.createOutputChannel('Intended Cloud demo')
  context.subscriptions.push(output)
  const pending = new Map()
  let latest = Promise.resolve(undefined)
  const envFile = process.env.INTENDED_CLOUD_ENV
  const uploader = process.env.INTENDED_CLOUD_UPLOADER
  if (!envFile || !uploader || !existsSync(envFile) || !existsSync(uploader)) {
    output.appendLine('Cloud upload is disabled. Set INTENDED_CLOUD_ENV and INTENDED_CLOUD_UPLOADER before launching the example.')
    return { lastUpload: () => latest }
  }
  context.subscriptions.push(api.onDidRunEvent(({ project, event }) => {
    // shortcut: one active run per project; the demo runs serially because intermediate events have no run id.
    if (event.type === 'run:start') pending.set(project.root, { id: event.runId, lines: [] })
    const run = pending.get(project.root)
    if (!run) return
    run.lines.push(JSON.stringify(event))
    if (event.type !== 'run:end') return
    pending.delete(project.root)
    const directory = join(project.root, '.intended', 'cloud')
    const file = join(directory, `${run.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.ndjson`)
    try {
      mkdirSync(directory, { recursive: true })
      writeFileSync(file, run.lines.join('\n') + '\n')
    } catch {
      output.appendLine('Cloud upload skipped: could not save the event stream. Test results are unchanged.')
      latest = Promise.resolve({ ok: false, runId: run.id })
      return
    }
    latest = new Promise(resolveUpload => {
      const node = vscode.workspace.getConfiguration('intended').get('nodePath') || 'node'
      execFile(node, [`--env-file=${resolve(envFile)}`, resolve(uploader), 'upload', file, '--root', project.root, '--strict', '--no-artifacts'], {
        cwd: project.root, timeout: 60_000, maxBuffer: 1_000_000,
      }, (error) => {
        if (error) {
          output.appendLine(`Cloud upload failed for ${run.id}. Test results are unchanged. Check the endpoint and upload token.`)
          output.show(true)
          resolveUpload({ ok: false, runId: run.id })
          return
        }
        const result = { ok: true, runId: run.id, total: event.total, passed: event.passed, failed: event.failed }
        try { writeFileSync(join(directory, 'last-upload.json'), JSON.stringify(result, null, 2)) }
        catch { output.appendLine('Uploaded successfully, but could not save the local receipt.') }
        output.appendLine(`Uploaded ${run.id}: ${event.passed} passed, ${event.failed} failed (${event.total} total). Refresh the browser dashboard to see this run.`)
        resolveUpload(result)
      })
    })
  }))
  output.appendLine('Ready. Runs from the Testing view or Intended explorer will upload to the configured Cloud project.')
  return { lastUpload: () => latest }
}
