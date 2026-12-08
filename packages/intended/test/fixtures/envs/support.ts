import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineEnvironment } from 'intended'

const log = (root: string, line: string) => appendFileSync(join(root, 'env.log'), line + '\n')

export const server = defineEnvironment('server', {
  scope: 'run',
  setup: ({ root }) => {
    log(root, 'run setup')
    return { url: 'http://127.0.0.1:9', root }
  },
  teardown: ({ root }) => log(root, 'run teardown'),
})

export const db = defineEnvironment('db', {
  scope: 'worker',
  setup: ({ root, worker }) => {
    log(root, `worker setup ${worker!.index}`)
    return { root, name: `db_${worker!.index}` }
  },
  teardown: ({ root, name }) => log(root, `worker teardown ${name}`),
})

export const scratch = defineEnvironment('scratch', {
  scope: 'intent',
  setup: ({ root, t }) => ({ root, ns: t!.namespace }),
  teardown: ({ root, ns }) => log(root, `intent teardown ${ns}`),
})

export const notConfigured = defineEnvironment('notConfigured', { scope: 'run', setup: () => 1 })
