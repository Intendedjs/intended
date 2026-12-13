import { readFile, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The built site (`pnpm build`). */
export const ROOT = fileURLToPath(new URL('./dist/', import.meta.url))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

/** Minimal static server for the built site (local preview and E2E), with the site's own 404 page. */
export function serveSite(): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
    const file = join(ROOT, path)
    if (!file.startsWith(ROOT)) return void res.writeHead(403).end()
    // `/cli` → `/cli/`, as a static host does, so relative URLs on the page resolve.
    if (!path.endsWith('/') && (await stat(file).catch(() => undefined))?.isDirectory()) return void res.writeHead(301, { location: `${url.pathname}/${url.search}` }).end()
    try {
      const target = path.endsWith('/') ? join(file, 'index.html') : file
      const body = await readFile(target)
      res.writeHead(200, { 'content-type': TYPES[extname(target)] ?? 'application/octet-stream' }).end(body)
    } catch {
      const page = await readFile(join(ROOT, '404.html')).catch(() => 'not found')
      res.writeHead(404, { 'content-type': typeof page === 'string' ? 'text/plain' : TYPES['.html']! }).end(page)
    }
  })
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4174)
  serveSite().listen(port, () => console.log(`intendedjs.com preview of dist/ on http://localhost:${port}`))
}
