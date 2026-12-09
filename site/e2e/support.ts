import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { defineEnvironment } from 'intended'
import { serveSite } from '../serve.ts'

const servers = new Map<string, Server>()

/** The site, built from the current Markdown once per run and served from dist/. Workers receive `{ url }`. */
export const site = defineEnvironment('site', {
  scope: 'run',
  async setup() {
    const { build } = await import('astro')
    await build({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error' })
    const server = serveSite()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    servers.set(url, server)
    return { url }
  },
  teardown: ({ url }) => new Promise<void>((resolve) => servers.get(url)!.close(() => resolve())),
})
