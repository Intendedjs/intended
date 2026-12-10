import { defineConfig } from 'intended'

export default defineConfig({
  exclude: ['**/fixtures/**', 'examples/*/seeded/**', 'bench/.cache/**'],
  // The self-tests spawn CLI processes, so they need more than the 5s default.
  timeout: 30_000,
  projects: {
    e2e: { timeout: 30_000, pool: 'processes', isolation: 'intent' },
  },
})
