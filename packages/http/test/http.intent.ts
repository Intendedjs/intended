import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { intent, expect, defineEnvironment } from 'intended'
import { api, http } from '@intendedjs/http'

/** An echo server: reports method, path, query, headers and body; sets a cookie on /login. */
const echo = defineEnvironment('echo', {
  scope: 'worker',
  setup: async () => {
    const server: Server = createServer((req, res) => {
      let body = ''
      req.on('data', (d: Buffer) => (body += d))
      req.on('end', () => {
        const url = new URL(req.url!, 'http://x')
        if (url.pathname === '/login') res.setHeader('set-cookie', ['sid=abc123; HttpOnly; Path=/', 'theme=dark'])
        if (url.pathname === '/text') return res.end('plain words')
        res.writeHead(url.pathname === '/missing' ? 404 : 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), cookie: req.headers.cookie ?? null, auth: req.headers.authorization ?? null, body: body ? JSON.parse(body) : null }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  },
  teardown: ({ server }) => new Promise((r) => server.close(r)),
})

type Echo = { method: string; path: string; query: Record<string, string>; cookie: string | null; auth: string | null; body: unknown }

intent('JSON requests and responses round-trip')
  .given(echo)
  .and(api(({ echo }: { echo: { url: string } }) => echo.url))
  .when('posting JSON with a query', async ({ api }) => ({ res: await api.post<Echo>('/orders', { qty: 2 }, { query: { dry: true } }) }))
  .then('the server saw method, path, query and body', ({ res }) => expect(res.body).toMatchObject({ method: 'POST', path: '/orders', query: { dry: 'true' }, body: { qty: 2 } }))
  .and('status and ok are set', ({ res }) => {
    expect(res.status).toBe(200)
    expect(res.ok).toBe(true)
  })

intent('non-2xx responses resolve and text bodies stay text')
  .given(echo)
  .when('requesting a missing route and a text route', async ({ echo }) => {
    const client = http(echo.url)
    return { missing: await client.get('/missing'), plain: await client.get<string>('/text') }
  })
  .then('404 is a normal response', ({ missing }) => expect(missing).toMatchObject({ status: 404, ok: false }))
  .and('text is not parsed', ({ plain }) => expect(plain.body).toBe('plain words'))

intent('cookies persist across requests and headers can be layered')
  .given(echo)
  .when('logging in, then calling with an auth header', async ({ echo }) => {
    const client = http(echo.url)
    await client.post('/login')
    return { client, res: await client.with({ authorization: 'Bearer t' }).get<Echo>('/me') }
  })
  .then('the session cookie was sent back', ({ res }) => expect(res.body.cookie).toBe('sid=abc123; theme=dark'))
  .and('the extra header was sent', ({ res }) => expect(res.body.auth).toBe('Bearer t'))
  .and('the jar is readable', ({ client }) => expect(client.cookies.get('sid')).toBe('abc123'))
