import { defineConfig } from 'intended'
import { shop } from './e2e/support.ts'

export default defineConfig({
  environments: [shop],
  exclude: ['seeded/**'],
  timeout: 20_000,
  projects: {
    // Browser flows: hard isolation and full parallelism across intents.
    e2e: { pool: 'processes', isolation: 'intent' },
  },
})
