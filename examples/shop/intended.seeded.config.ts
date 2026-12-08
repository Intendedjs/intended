import { defineConfig } from 'intended'
import { shop } from './e2e/support.ts'

/** Runs only the seeded-failure demo, used by test/diagnosis.intent.ts and the agent demo. */
export default defineConfig({
  environments: [shop],
  include: ['seeded/*.intent.ts'],
  timeout: 20_000,
  pool: 'processes',
})
