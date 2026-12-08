import { defineConfig } from 'intended'
import { server } from './support.ts'

export default defineConfig({ environments: [server], workers: 2 })
