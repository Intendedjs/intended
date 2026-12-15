import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { defineEnvironment } from 'intended'

const servers = new Map<string, Server>()

export const server = defineEnvironment('server', {
  scope: 'worker',
  async setup() {
    const instance = createServer((req, res) => {
      const path = new URL(req.url!, 'http://127.0.0.1').pathname
      if (path !== '/api/no-cors') res.setHeader('Access-Control-Allow-Origin', '*')
      if (path === '/api/500') {
        res.writeHead(500).end('server bug')
      } else if (path === '/api/no-cors') {
        res.end('no CORS header')
      } else if (/^\/[a-z-]+\.(html|js)$/.test(path)) {
        try {
          const body = readFileSync(new URL(`.${path}`, import.meta.url))
          res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/html')
          res.end(body)
        } catch {
          res.writeHead(404).end('missing')
        }
      } else {
        res.writeHead(404).end('missing')
      }
    })
    await new Promise<void>((resolve, reject) => {
      instance.once('error', reject)
      instance.listen(0, '127.0.0.1', resolve)
    })
    const url = `http://127.0.0.1:${(instance.address() as AddressInfo).port}`
    servers.set(url, instance)
    return { url }
  },
  teardown: ({ url }) => new Promise<void>((resolve, reject) => {
    const instance = servers.get(url)!
    instance.close((error) => {
      servers.delete(url)
      if (error) reject(error)
      else resolve()
    })
    instance.closeAllConnections()
  }),
})
