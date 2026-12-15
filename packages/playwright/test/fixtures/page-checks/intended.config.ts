import { defineConfig } from 'intended'

export default defineConfig({ workers: 1, pool: 'processes', timeout: 30_000 })
