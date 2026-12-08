import { defineConfig } from 'intended'

export default defineConfig({
  exclude: ['**/fixtures/**'],
  timeout: 30_000,
  projects: { e2e: { pool: 'processes', isolation: 'intent' } },
})
