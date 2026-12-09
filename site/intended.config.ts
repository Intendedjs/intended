import { defineConfig } from 'intended'
import { site } from './e2e/support.ts'

export default defineConfig({
  environments: [site],
  timeout: 20_000,
  projects: { e2e: { pool: 'processes', isolation: 'intent' } },
})
