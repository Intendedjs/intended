// The docs pages come from the Markdown files in the repository, so GitHub and the site show the same text. Each file's
// `#` heading becomes the page title, and links between files become links between pages.
import { readFile } from 'node:fs/promises'
import { dirname, join, normalize, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Loader } from 'astro/loaders'

export const REPO = fileURLToPath(new URL('../../', import.meta.url))
export const GITHUB = 'https://github.com/intendedjs/intended'

/** Repository file → page slug. Order does not matter; the sidebar in astro.config.ts sets it. */
export const PAGES: Record<string, string> = {
  'docs/why-intended.md': 'why-intended',
  'docs/getting-started.md': 'getting-started',
  'docs/writing-intents.md': 'writing-intents',
  'docs/assertions.md': 'assertions',
  'docs/configuration.md': 'configuration',
  'docs/cli.md': 'cli',
  'docs/agents.md': 'agents',
  'packages/vscode/README.md': 'vscode',
  'packages/jetbrains/README.md': 'jetbrains',
  'packages/codemod/README.md': 'migrating',
  'packages/playwright/README.md': 'packages/playwright',
  'packages/http/README.md': 'packages/http',
  'packages/mcp/README.md': 'packages/mcp',
  'examples/shop/README.md': 'shop-example',
  'docs/ARCHITECTURE.md': 'architecture',
  'docs/adr/README.md': 'decisions',
  'docs/adr/0001-chained-builder-api.md': 'decisions/0001-chained-builder-api',
  'docs/adr/0002-plain-object-merge-rule.md': 'decisions/0002-plain-object-merge-rule',
  'docs/adr/0003-event-stream-is-the-only-interface.md': 'decisions/0003-event-stream-is-the-only-interface',
  'docs/adr/0004-workers-keep-registries.md': 'decisions/0004-workers-keep-registries',
  'docs/adr/0005-node-22-type-stripping.md': 'decisions/0005-node-22-type-stripping',
}

/** Links to these go to a page too: the docs index is the home page, the ADR folder is the decision log. */
const ALIASES: Record<string, string> = { 'docs/index.md': '', 'docs/adr': 'decisions', 'docs/README.md': '' }

/** Where a link in `file` should point on the site: a page, or the file on GitHub. External links stay as they are. */
export function siteHref(file: string, href: string, image = false): string {
  if (/^([a-z]+:|#|\/)/i.test(href)) return href
  const [path = '', hash = ''] = href.split(/(?=#)/)
  const target = normalize(join(dirname(file), path)).split('\\').join('/').replace(/\/$/, '')
  if (image) return `https://raw.githubusercontent.com/intendedjs/intended/main/${target}${hash}`
  const slug = PAGES[target] ?? ALIASES[target]
  if (slug !== undefined) return `/${slug}${slug ? '/' : ''}${hash}`
  // Anything else in the repository (source, the roadmap, a folder) opens on GitHub.
  return `${GITHUB}/${/\.[a-z0-9]+$/i.test(target) ? 'blob' : 'tree'}/main/${target}${hash}`
}

/** Splits off the `#` title and rewrites links; the first paragraph doubles as the page description. */
export function toPage(file: string, source: string): { title: string; description?: string; body: string } {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const at = lines.findIndex((l) => /^# /.test(l))
  if (at === -1) throw new Error(`${file} has no "# " title`)
  const title = lines[at]!.slice(2).trim()
  const body = lines.slice(at + 1).join('\n').replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (_m, open: string, href: string, close: string) => open + siteHref(file, href, open.startsWith('!')) + close)
  const first = body.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^(#|```|\||-|\*|>|<)/.test(p))
  const description = first
    ?.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
  return { title, ...(description ? { description } : {}), body }
}

/** A content loader for the docs collection that reads `PAGES` from the repository. */
export function repoDocs(): Loader {
  return {
    name: 'intended-repo-docs',
    async load({ store, parseData, renderMarkdown, generateDigest, watcher, logger }) {
      const sync = async () => {
        store.clear()
        for (const [file, id] of Object.entries(PAGES)) {
          const source = await readFile(join(REPO, file), 'utf8')
          const { title, description, body } = toPage(file, source)
          const data = await parseData({ id, data: { title, ...(description ? { description } : {}) } })
          store.set({ id, data, body, filePath: relative(fileURLToPath(new URL('../', import.meta.url)), join(REPO, file)), digest: generateDigest(source), rendered: await renderMarkdown(body) })
        }
      }
      await sync()
      // `astro dev` picks up edits to the repository's Markdown.
      const files = new Set(Object.keys(PAGES).map((f) => join(REPO, f)))
      for (const f of files) watcher?.add(f)
      watcher?.on('change', (changed) => {
        if (!files.has(normalize(changed))) return
        logger.info(`reloading docs: ${relative(REPO, changed)}`)
        void sync()
      })
    },
  }
}
