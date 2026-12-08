import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { FAILING, type ErrorInfo, type EventOf, type RunEvent, type Status } from './events.ts'
import { renderSnapshot } from './format.ts'
import type { Reporter, ReporterOptions } from './reporters.ts'

type Intent = { end: EventOf<'intent:end'>; steps: EventOf<'step:end'>[]; logs: string[]; attempts: number }

const ICON: Record<Status, string> = { passed: '✓', failed: '✗', timeout: '✗', crashed: '✗', blocked: '–', skipped: '○', todo: '□', flaky: '~' }
const GROUP: Record<Status, string> = { passed: 'passed', failed: 'failed', timeout: 'failed', crashed: 'failed', blocked: 'failed', flaky: 'flaky', skipped: 'skipped', todo: 'todo' }
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
/** Marks a folder as ours, so a rerun may replace it and nothing else ever gets deleted. */
const GENERATOR = '<meta name="generator" content="Intended">'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c]};`)
const ms = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`)
/** Feature path and title from an ID, without the internal row hash of `each` intents. */
const path = (id: string) => id.split('::').slice(1).join('::').replace(/ \[[0-9a-z]+(#\d+)?\]$/, '')

/**
 * A self-contained HTML report: one folder with index.html and copies of every artifact, so CI can
 * upload it as is. Readable without JavaScript (native <details>); a small script adds filters and search.
 */
export function html(o: ReporterOptions): Reporter {
  const dir = resolve(o.output ?? '.intended/report')
  const index = join(dir, 'index.html')
  const ours = () => existsSync(index) && readFileSync(index, 'utf8').includes(GENERATOR)
  if (existsSync(dir) && readdirSync(dir).length && !ours())
    throw new Error(`html report: ${dir} is not empty and does not hold an Intended report; pick another folder (html=<dir>)`)
  const intents = new Map<string, Intent>()
  const steps = new Map<string, EventOf<'step:end'>[]>()
  const logs = new Map<string, string[]>()
  const errors: EventOf<'run:error'>[] = []
  let start: EventOf<'run:start'> | undefined
  return {
    onEvent(e: RunEvent) {
      if (e.type === 'run:start') start = e
      else if (e.type === 'run:error') errors.push(e)
      else if (e.type === 'intent:start') {
        // Each attempt starts clean: the report shows the final attempt.
        steps.set(e.id, [])
        logs.set(e.id, [])
      }
      else if (e.type === 'step:end') steps.get(e.id)?.push(e)
      else if (e.type === 'log' && e.id) logs.set(e.id, [...(logs.get(e.id) ?? []), e.text])
      else if (e.type === 'intent:end' && e.final) intents.set(e.id, { end: e, steps: steps.get(e.id) ?? [], logs: logs.get(e.id) ?? [], attempts: e.attempt })
      else if (e.type === 'run:end') {
        rmSync(join(dir, 'artifacts'), { recursive: true, force: true })
        mkdirSync(join(dir, 'artifacts'), { recursive: true })
        writeFileSync(index, renderReport({ start, end: e, errors, intents: [...intents.values()], copy: copier(dir) }))
        o.write(`html report: ${index}\n`)
      }
    },
  }
}

/** Copies an artifact into the report folder; returns its path relative to index.html. */
function copier(dir: string) {
  let n = 0
  return (file: string): string | undefined => {
    if (!existsSync(file)) return undefined
    const name = `${++n}-${basename(file).replace(/[^\w.-]/g, '_')}`
    copyFileSync(file, join(dir, 'artifacts', name))
    return `artifacts/${name}`
  }
}

export function renderReport(r: { start?: EventOf<'run:start'>; end: EventOf<'run:end'>; errors: EventOf<'run:error'>[]; intents: Intent[]; copy: (file: string) => string | undefined }): string {
  const counts = { all: r.intents.length, failed: 0, flaky: 0, passed: 0, skipped: 0, todo: 0 } as Record<string, number>
  for (const i of r.intents) counts[GROUP[i.end.status]]!++
  const byFile = [...Map.groupBy(r.intents, (i) => i.end.file)].sort(([a], [b]) => a.localeCompare(b))
  const ok = r.end.status === 'passed'
  const when = r.start?.time ? new Date(r.start.time) : new Date()
  const snaps = r.end.snapshots
  const meta = [
    `${r.end.total} intents`,
    ms(r.end.durationMs),
    r.start && `${r.start.workers} worker${r.start.workers === 1 ? '' : 's'}`,
    r.start && `${r.start.isolation} isolation`,
    r.start?.seed != null && `seed ${r.start.seed}`,
    snaps && [snaps.written && `${snaps.written} snapshots written`, snaps.updated && `${snaps.updated} updated`, snaps.obsolete && `${snaps.obsolete} obsolete`, snaps.removed && `${snaps.removed} removed`].filter(Boolean).join(', '),
  ].filter((m): m is string => !!m)

  const filters = (['all', 'failed', 'flaky', 'passed', 'skipped', 'todo'] as const)
    .filter((f) => f === 'all' || counts[f])
    .map((f) => `<button type="button" class="filter f-${f}" data-filter="${f}" aria-pressed="${f === 'all'}">${f === 'all' ? 'All' : f[0]!.toUpperCase() + f.slice(1)} <span class="n">${counts[f]}</span></button>`)
    .join('')

  const files = byFile
    .map(([file, items]) => {
      const failing = items.filter((i) => GROUP[i.end.status] === 'failed').length
      return `<section class="file" aria-label="${esc(file)}">
<h2><span class="path">${esc(file)}</span><span class="file-meta">${items.length} intent${items.length === 1 ? '' : 's'}${failing ? `, <span class="t-failed">${failing} failed</span>` : ''}</span></h2>
${items.map((i) => renderIntent(i, r.copy)).join('\n')}
</section>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${GENERATOR}
<title>${ok ? '✓' : '✗'} Intended report: ${r.end.failed ? `${r.end.failed} failed` : `${r.end.passed} passed`}</title>
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <div class="wrap">
    <div class="headline">
      <h1><span class="badge ${ok ? 'b-passed' : 'b-failed'}">${ok ? '✓ Passed' : '✗ Failed'}</span> Intended report</h1>
      <p class="meta">${meta.map(esc).join(' · ')} · <time datetime="${when.toISOString()}">${esc(when.toISOString().replace('T', ' ').slice(0, 19))} UTC</time></p>
    </div>
    <div class="controls">
      <div class="filters" role="group" aria-label="Filter by status">${filters}</div>
      <input type="search" id="search" placeholder="Search intents, steps and errors" aria-label="Search intents">
    </div>
  </div>
</header>
<main class="wrap">
${r.errors.length ? `<section class="run-errors" aria-label="Run errors"><h2>Run errors</h2>${r.errors.map((e) => `<pre class="error-block">${esc(e.message)}${e.stack ? `\n${esc(e.stack)}` : ''}</pre>`).join('')}</section>` : ''}
${files || '<p class="empty">No intents ran.</p>'}
<p class="empty" id="no-match" hidden>No intents match.</p>
</main>
<footer class="wrap">Generated by Intended. Rerun a failure with the command shown on it.</footer>
<script>${SCRIPT}</script>
</body>
</html>
`
}

function renderIntent(i: Intent, copy: (file: string) => string | undefined): string {
  const { end } = i
  const group = GROUP[end.status]
  const open = group === 'failed' || group === 'flaky'
  const title = path(end.id)
  const parts = title.split(' > ')
  const shownSteps = i.steps.length ? i.steps : []
  const search = [title, end.loc, ...i.steps.map((s) => `${s.keyword} ${s.title}`), end.error?.message ?? '', ...i.steps.map((s) => s.error?.message ?? '')].join('\n').toLowerCase()
  const label = end.status === 'flaky' ? `flaky, passed on attempt ${end.attempt}` : end.status

  const body: string[] = []
  if (shownSteps.length) {
    body.push(`<ol class="steps">${shownSteps
      .map((s) => `<li class="step s-${GROUP[s.status]}"><span class="icon" aria-hidden="true">${ICON[s.status]}</span><span class="kw kw-${s.kind}">${esc(s.keyword)}</span> <span class="step-title">${esc(s.title)}</span>${s.status === 'blocked' ? ' <span class="note">blocked</span>' : s.status === 'timeout' ? ' <span class="note">timed out</span>' : ''}<span class="dur">${ms(s.durationMs)}</span>${s.error ? renderError(s.error) : ''}</li>`)
      .join('')}</ol>`)
  } else if (end.status === 'skipped' || end.status === 'todo') {
    body.push(`<p class="note">${end.status === 'todo' ? 'Not written yet.' : 'Skipped.'}</p>`)
  }
  if (end.error && !i.steps.some((s) => s.error)) body.push(renderError(end.error))
  if (end.context && Object.keys(end.context).length) body.push(`<h4>Context</h4><pre class="block">${esc(renderSnapshot(end.context))}</pre>`)
  const output = i.logs.join('')
  if (output.trim()) body.push(`<h4>Output</h4><pre class="block">${esc(output.trimEnd())}</pre>`)
  const artifacts = end.artifacts.map((a) => ({ ...a, href: copy(a.path) }))
  if (artifacts.length) {
    body.push(`<h4>Artifacts</h4><ul class="artifacts">${artifacts
      .map((a) => {
        if (!a.href) return `<li class="missing">${esc(a.name)} <span class="note">(file missing)</span></li>`
        if (IMAGE.test(a.path)) return `<li class="image"><a href="${esc(a.href)}"><img src="${esc(a.href)}" alt="${esc(a.name)}" loading="lazy"></a><span>${esc(a.name)}</span></li>`
        const hint = extname(a.path) === '.zip' && /trace/i.test(a.name) ? ` <span class="note">open with <code>npx playwright show-trace</code></span>` : ''
        return `<li><a href="${esc(a.href)}" download>${esc(a.name)}</a>${hint}</li>`
      })
      .join('')}</ul>`)
  }
  if (end.rerun) body.push(`<div class="rerun"><code>${esc(end.rerun)}</code><button type="button" class="copy" data-copy="${esc(end.rerun)}">Copy</button></div>`)

  return `<details class="intent i-${group}" data-status="${group}" data-search="${esc(search)}"${open ? ' open' : ''}>
<summary><span class="icon" aria-hidden="true">${ICON[end.status]}</span><span class="title">${parts.slice(0, -1).map((p) => `<span class="feature">${esc(p)} ›</span> `).join('')}${esc(parts.at(-1)!)}</span><span class="status-label">${esc(label)}</span><span class="dur">${ms(end.durationMs)}</span></summary>
<div class="body">
<p class="loc">${esc(end.loc)}</p>
${body.join('\n')}
</div>
</details>`
}

function renderError(e: ErrorInfo): string {
  const diff = e.diff
    ? `<p class="legend"><span class="del">- expected</span> <span class="ins">+ received</span></p><pre class="diff">${e.diff
        .split('\n')
        .map((l) => `<span class="${l.startsWith('-') ? 'del' : l.startsWith('+') ? 'ins' : 'ctx'}">${esc(l) || ' '}</span>`)
        .join('')}</pre>`
    : e.expected !== undefined || e.actual !== undefined
      ? `<dl class="values">${e.expected !== undefined ? `<dt>Expected</dt><dd><code>${esc(e.expected)}</code></dd>` : ''}${e.actual !== undefined ? `<dt>Received</dt><dd><code>${esc(e.actual)}</code></dd>` : ''}</dl>`
      : ''
  return `<div class="error"><p class="message">${e.name ? `<strong>${esc(e.name)}:</strong> ` : ''}${esc(e.message)}</p>${diff}${e.loc ? `<p class="at">at ${esc(e.loc)}</p>` : ''}${e.ambiguous ? '<p class="note">Ambiguous: several concurrent intents were running.</p>' : ''}${e.stack ? `<details class="stack"><summary>Stack</summary><pre class="block">${esc(e.stack)}</pre></details>` : ''}</div>`
}

const CSS = `
:root { --ink:#1c1917; --muted:#57534e; --faint:#a8a29e; --line:#e7e5e4; --bg:#fafaf9; --card:#fff; --code:#f5f5f4;
  --pass:#15803d; --pass-bg:#f0fdf4; --fail:#b91c1c; --fail-bg:#fef2f2; --flaky:#a16207; --flaky-bg:#fefce8; --skip:#78716c;
  --accent:#0f766e; --on-accent:#fff; --ins:#dcfce7; --del:#fee2e2; --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --ink:#f5f5f4; --muted:#a8a29e; --faint:#78716c; --line:#292524; --bg:#0c0a09; --card:#1c1917; --code:#292524;
  --pass:#4ade80; --pass-bg:#052e16; --fail:#f87171; --fail-bg:#2a0a0a; --flaky:#facc15; --flaky-bg:#2a2205; --skip:#a8a29e; --accent:#2dd4bf; --on-accent:#042f2e; --ins:#14351f; --del:#3b1212; } }
* { box-sizing: border-box; }
body { margin: 0; font: 15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; color: var(--ink); background: var(--bg); }
.wrap { max-width: 1100px; margin: 0 auto; padding: 0 20px; }
header.top { position: sticky; top: 0; z-index: 5; background: var(--bg); border-bottom: 1px solid var(--line); padding: 16px 0 12px; }
h1 { font-size: 20px; margin: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.meta { margin: 4px 0 12px; color: var(--muted); font-size: 13px; }
.badge { font-size: 13px; font-weight: 600; padding: 2px 10px; border-radius: 999px; }
.b-passed { color: var(--pass); background: var(--pass-bg); } .b-failed { color: var(--fail); background: var(--fail-bg); }
.controls { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.filters { display: flex; gap: 6px; flex-wrap: wrap; }
.filter { font: 500 13px system-ui,sans-serif; padding: 5px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--card); color: var(--ink); cursor: pointer; }
.filter .n { color: var(--muted); margin-left: 2px; }
.filter[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.f-failed .n { color: var(--fail); } .f-flaky .n { color: var(--flaky); } .f-passed .n { color: var(--pass); }
#search { flex: 1 1 240px; max-width: 360px; font: 14px system-ui,sans-serif; padding: 6px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); }
button:focus-visible, #search:focus-visible, summary:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
main.wrap { padding-top: 16px; padding-bottom: 32px; }
section.file { margin: 0 0 20px; }
section.file > h2 { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; font: 600 13px var(--mono); margin: 0 0 8px; color: var(--muted); }
.file-meta { font-family: system-ui,sans-serif; font-weight: 400; }
.t-failed { color: var(--fail); }
details.intent { background: var(--card); border: 1px solid var(--line); border-radius: 10px; margin: 0 0 8px; overflow: hidden; }
details.intent.i-failed { border-left: 3px solid var(--fail); } details.intent.i-flaky { border-left: 3px solid var(--flaky); }
details.intent > summary { display: grid; grid-template-columns: 20px minmax(0,1fr) auto auto; gap: 10px; align-items: baseline; padding: 10px 14px; cursor: pointer; list-style: none; }
details.intent > summary::-webkit-details-marker { display: none; }
.title { overflow-wrap: anywhere; font-weight: 500; } .feature { color: var(--muted); font-weight: 400; }
.icon { font-weight: 700; text-align: center; }
.i-passed > summary .icon, .s-passed .icon { color: var(--pass); } .i-failed > summary .icon, .s-failed .icon { color: var(--fail); }
.i-flaky > summary .icon { color: var(--flaky); } .i-skipped > summary .icon, .i-todo > summary .icon { color: var(--skip); }
.status-label { font-size: 12px; color: var(--muted); } .i-failed .status-label { color: var(--fail); } .i-flaky .status-label { color: var(--flaky); }
.dur { font: 12px var(--mono); color: var(--faint); white-space: nowrap; }
.body { padding: 0 14px 14px 44px; border-top: 1px solid var(--line); }
.loc { font: 12px var(--mono); color: var(--faint); margin: 8px 0; }
ol.steps { list-style: none; padding: 0; margin: 0 0 8px; }
.step { display: grid; grid-template-columns: 20px auto minmax(0,1fr) auto; gap: 0 8px; align-items: baseline; padding: 3px 0; }
.step .error { grid-column: 2 / -1; }
.step-title { overflow-wrap: anywhere; }
.kw { font-weight: 600; } .kw-given { color: #2563eb; } .kw-when { color: #9333ea; } .kw-then { color: var(--accent); }
@media (prefers-color-scheme: dark) { .kw-given { color: #60a5fa; } .kw-when { color: #c084fc; } }
.s-blocked, .s-skipped { color: var(--faint); } .s-blocked .icon { color: var(--faint); }
.note { color: var(--muted); font-size: 13px; }
.error { margin: 6px 0 4px; padding: 10px 12px; background: var(--fail-bg); border-radius: 8px; }
.message { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--mono); font-size: 13px; color: var(--fail); }
.at { margin: 6px 0 0; font: 12px var(--mono); color: var(--muted); }
pre { margin: 6px 0 0; font: 12.5px/1.5 var(--mono); overflow-x: auto; }
pre.diff { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 8px 0; }
.legend { margin: 8px 0 0; font: 12px var(--mono); } .legend span { padding: 1px 6px; border-radius: 4px; }
pre.diff span { display: block; padding: 0 10px; } .del { background: var(--del); } .ins { background: var(--ins); } .ctx { color: var(--muted); }
pre.block, .error-block { background: var(--code); border-radius: 6px; padding: 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
dl.values { display: grid; grid-template-columns: auto minmax(0,1fr); gap: 2px 10px; margin: 6px 0 0; font-size: 13px; }
dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
code { font-family: var(--mono); font-size: 0.92em; }
h4 { margin: 12px 0 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
ul.artifacts { list-style: none; padding: 0; margin: 6px 0 0; display: flex; flex-wrap: wrap; gap: 10px; }
.artifacts li.image { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.artifacts img { display: block; max-width: min(320px, 100%); max-height: 220px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
.artifacts a { color: var(--accent); }
details.stack > summary { cursor: pointer; font-size: 12px; color: var(--muted); margin-top: 6px; }
.rerun { display: flex; gap: 8px; align-items: center; margin-top: 12px; padding: 6px 6px 6px 10px; background: var(--code); border-radius: 8px; }
.rerun code { flex: 1; overflow-x: auto; white-space: nowrap; font-size: 12.5px; }
.copy { font: 600 12px system-ui,sans-serif; padding: 4px 10px; border: 0; border-radius: 6px; background: var(--accent); color: var(--on-accent); cursor: pointer; }
time { white-space: nowrap; }
.run-errors h2 { font-size: 15px; color: var(--fail); margin: 0 0 6px; } .error-block { color: var(--fail); }
.empty { color: var(--muted); text-align: center; padding: 32px 0; }
footer { color: var(--faint); font-size: 12px; padding-bottom: 24px; }
@media (max-width: 640px) {
  details.intent > summary { grid-template-columns: 18px minmax(0,1fr) auto; } details.intent > summary .status-label { display: none; }
  .body { padding-left: 14px; } #search { max-width: none; }
}
`

const SCRIPT = `
const filters = [...document.querySelectorAll('.filter')]
const search = document.getElementById('search')
let status = 'all'
function apply() {
  const q = search.value.trim().toLowerCase()
  let shown = 0
  for (const el of document.querySelectorAll('details.intent')) {
    const hit = (status === 'all' || el.dataset.status === status) && (!q || el.dataset.search.includes(q))
    el.hidden = !hit
    if (hit) shown++
  }
  for (const section of document.querySelectorAll('section.file')) section.hidden = !section.querySelector('details.intent:not([hidden])')
  document.getElementById('no-match').hidden = shown > 0
}
for (const b of filters) b.addEventListener('click', () => {
  status = b.dataset.filter
  for (const f of filters) f.setAttribute('aria-pressed', String(f === b))
  apply()
})
search.addEventListener('input', apply)
for (const b of document.querySelectorAll('.copy')) b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied' } catch { b.textContent = 'Select and copy' }
  setTimeout(() => (b.textContent = 'Copy'), 1500)
})
`
