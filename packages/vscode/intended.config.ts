import { defineConfig } from 'intended'

export default defineConfig({
  exclude: ['**/fixtures/**'],
  timeout: 30_000,
})
