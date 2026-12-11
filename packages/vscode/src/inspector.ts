// The Inspector view's page: one intent's last result, step by step, with the failure, its diff, the context and the
// files the run kept. Pure HTML from data, so it is unit-tested without VS Code; the page posts its buttons back.
import type { IntentMeta, Status } from 'intended'
import { FAILED, parseLoc, type IntentResult, type Loc } from './model.ts'

/** What the page asks the extension to do. */
export type InspectorMessage = { type: 'run' | 'debug' } | { type: 'open'; loc: Loc } | { type: 'openFile'; path: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const MARK: Record<Status, [string, string]> = {
  passed: ['✓', 'passed'],
  flaky: ['✓', 'flaky'],
  failed: ['✗', 'failed'],
  timeout: ['✗', 'failed'],
  crashed: ['✗', 'failed'],
  blocked: ['–', 'skipped'],
  skipped: ['–', 'skipped'],
  todo: ['–', 'skipped'],
}

const ms = (n: number) => (n < 1 ? '&#60;1 ms' : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`)

/** A button that opens `loc` in the editor. */
const openLink = (loc: string | undefined, text: string) => {
  const l = parseLoc(loc)
  return l ? `<a href="#" data-open="${esc(JSON.stringify(l))}">${esc(text)}</a>` : esc(text)
}

const where = (loc: string | undefined) => {
  const l = parseLoc(loc)
  return l ? openLink(loc, `${l.file.split('/').at(-1)}:${l.line}`) : ''
}

/** The page body for one intent, or a hint when there is nothing to show. */
export function inspectorBody(intent: IntentMeta | undefined, result: IntentResult | undefined): string {
  if (!intent) return '<p class="empty">Select an intent in Features or Steps to see its last result. After a run, the latest failure shows here.</p>'
  const [mark, cls] = result ? MARK[result.status] : ['○', 'none']
  const header = `<header>
  <h2><span class="mark ${cls}" aria-hidden="true">${mark}</span>${esc(intent.title)}</h2>
  <p class="meta">${result ? `<span class="${cls}">${result.status}</span>${result.attempt > 1 ? ` on attempt ${result.attempt}` : ''} · ${ms(result.durationMs)} · ` : 'not run yet · '}${where(intent.loc)}</p>
  <div class="actions"><button data-cmd="run">Run</button><button data-cmd="debug" class="secondary">Debug</button></div>
</header>`
  const steps = intent.steps
    .map((s, i) => {
      const r = result?.steps.find((x) => x.index === i)
      const [m, c] = r ? MARK[r.status] : ['○', 'none']
      return `<li class="${c}"><span class="mark" aria-hidden="true">${m}</span><span class="kw">${esc(s.keyword)}</span> ${openLink(s.loc, s.title)}${r && r.status !== 'blocked' && r.status !== 'skipped' ? `<span class="time">${ms(r.durationMs)}</span>` : ''}</li>`
    })
    .join('\n')
  const parts = [header, `<section><h3>Steps</h3><ol class="steps">${steps}</ol></section>`]
  const error = result && FAILED.has(result.status) ? (result.error ?? result.steps.find((s) => s.error)?.error) : undefined
  if (error) {
    const name = error.name && error.name !== 'AssertionError' ? `${error.name}: ` : ''
    // The line diff goes deep into nested values; expected and received are one-line summaries.
    const diff = error.diff
      ? `<p class="legend"><span class="expected">- expected</span> <span class="actual">+ received</span></p><pre class="lines">${error.diff
          .split('\n')
          .map((l) => (l.startsWith('-') ? `<span class="expected">${esc(l)}</span>` : l.startsWith('+') ? `<span class="actual">${esc(l)}</span>` : esc(l)))
          .join('\n')}</pre>`
      : error.expected !== undefined && error.actual !== undefined
        ? `<div class="diff"><div><h4>Expected</h4><pre class="expected">${esc(error.expected)}</pre></div><div><h4>Received</h4><pre class="actual">${esc(error.actual)}</pre></div></div>`
        : ''
    parts.push(`<section class="failure"><h3>Failure</h3><pre class="message">${esc(name + error.message)}</pre>${diff}${error.loc ? `<p>at ${where(error.loc)}</p>` : ''}</section>`)
  }
  if (result?.context !== undefined) {
    const json = JSON.stringify(result.context, null, 2)
    parts.push(`<section><h3>Context</h3><pre class="context">${esc(json.length > 20_000 ? `${json.slice(0, 20_000)}\n…` : json)}</pre></section>`)
  }
  if (result?.metrics) {
    const rows = Object.entries(result.metrics).map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(String(value))}</dd>`).join('')
    parts.push(`<section><h3>Metrics</h3><dl class="metrics">${rows}</dl></section>`)
  }
  if (result?.artifacts.length) {
    const items = result.artifacts.map((a) => `<li><a href="#" data-file="${esc(a.path)}">${esc(a.name)}</a></li>`).join('')
    parts.push(`<section><h3>Files</h3><ul class="files">${items}</ul></section>`)
  }
  if (result?.rerun) parts.push(`<section><h3>Rerun from a terminal</h3><pre class="rerun">${esc(result.rerun)}</pre></section>`)
  return parts.join('\n')
}

const STYLE = `
body { padding: 0 12px 16px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); }
h2 { font-size: 1.15em; margin: 12px 0 4px; display: flex; gap: 6px; align-items: baseline; }
h3 { font-size: 0.85em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); margin: 18px 0 6px; }
h4 { font-size: 0.85em; margin: 0 0 4px; color: var(--vscode-descriptionForeground); font-weight: 600; }
.meta { margin: 0 0 10px; color: var(--vscode-descriptionForeground); }
.empty { color: var(--vscode-descriptionForeground); margin-top: 12px; line-height: 1.5; }
.actions { display: flex; gap: 6px; }
button { font: inherit; padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
a { color: var(--vscode-textLink-foreground); text-decoration: none; }
a:hover { text-decoration: underline; }
ol, ul { list-style: none; margin: 0; padding: 0; }
.steps li { display: flex; gap: 6px; align-items: baseline; padding: 2px 0; }
.steps .time { margin-left: auto; padding-left: 8px; color: var(--vscode-descriptionForeground); font-size: 0.9em; white-space: nowrap; }
.kw { color: var(--vscode-descriptionForeground); }
.steps a { color: inherit; }
.mark { width: 1em; flex: none; text-align: center; }
.passed .mark, .mark.passed, span.passed { color: var(--vscode-testing-iconPassed); }
.flaky .mark, .mark.flaky, span.flaky { color: var(--vscode-testing-iconQueued); }
.failed .mark, .mark.failed, span.failed { color: var(--vscode-testing-iconFailed); }
.skipped .mark, .mark.skipped, .none .mark, .mark.none { color: var(--vscode-testing-iconSkipped); }
.skipped, .none { color: var(--vscode-descriptionForeground); }
pre { margin: 0; padding: 8px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); background: var(--vscode-textCodeBlock-background); border-radius: 3px; }
.message { border-left: 3px solid var(--vscode-testing-iconFailed); }
.diff { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-top: 8px; }
pre.expected { border-left: 3px solid var(--vscode-testing-iconPassed); }
pre.actual { border-left: 3px solid var(--vscode-testing-iconFailed); }
span.expected { color: var(--vscode-testing-iconPassed); }
span.actual { color: var(--vscode-testing-iconFailed); }
.legend { margin: 8px 0 4px; font-size: 0.9em; }
.lines { margin-top: 0; }
.files li { padding: 2px 0; }
.metrics { display: grid; grid-template-columns: minmax(0, max-content) auto; gap: 2px 24px; justify-content: start; margin: 0; }
.metrics dt { overflow-wrap: anywhere; }
.metrics dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
`

const SCRIPT = `
const vscode = acquireVsCodeApi()
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-cmd],[data-open],[data-file]')
  if (!el) return
  e.preventDefault()
  if (el.dataset.cmd) vscode.postMessage({ type: el.dataset.cmd })
  else if (el.dataset.open) vscode.postMessage({ type: 'open', loc: JSON.parse(el.dataset.open) })
  else vscode.postMessage({ type: 'openFile', path: el.dataset.file })
})
`

/** The whole page: no remote content, inline style and one script allowed by nonce. */
export function inspectorHtml(body: string, csp: { source: string; nonce: string }): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp.source} 'unsafe-inline'; script-src 'nonce-${csp.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${STYLE}</style>
</head>
<body>
${body}
<script nonce="${csp.nonce}">${SCRIPT}</script>
</body>
</html>`
}
