// Exercise the publish artifacts from a consumer outside the workspace, without publishing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'intended-packages-')))
const packages = ['intended', 'http', 'playwright', 'codemod', 'mcp']
const run = (command: string, args: string[], cwd = dir) => execFileSync(command, args, {
  cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 10_000_000,
  env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
})
const node = (args: string[]) => run(process.execPath, args)
const write = (file: string, content: string) => writeFileSync(join(dir, file), content)
try {
  run('pnpm', ['build'], root)
  for (const pkg of packages) run('pnpm', ['pack', '--pack-destination', dir], join(root, 'packages', pkg))
  const tarballs = readdirSync(dir).filter(file => file.endsWith('.tgz')).map(file => join(dir, file))
  assert.equal(tarballs.length, packages.length)
  write('package.json', '{"private":true,"type":"module"}')
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs, 'typescript@~5.9.0', '@types/node@^24'])
  for (const pkg of packages) {
    const name = pkg === 'intended' ? pkg : `@intendedjs/${pkg}`
    const path = join(dir, 'node_modules', name)
    assert.equal(realpathSync(path), path, `${name} must be installed from a tarball, not linked`)
    const manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
    assert.equal(manifest.name, name)
    const targets = (value: unknown): void => {
      if (typeof value === 'string') {
        assert(value.startsWith('./dist/') || value.startsWith('./schema/') || value === './package.json', `${name}: unpublished target ${value}`)
        assert(existsSync(join(path, value)), `${name}: missing export ${value}`)
      } else for (const child of Object.values(value as object)) targets(child)
    }
    targets(manifest.exports)
    if (manifest.bin) targets(manifest.bin)
    for (const file of ['README.md', 'LICENSE']) assert(existsSync(join(path, file)), `${name}: missing ${file}`)
    console.log(`${name}@${manifest.version}: package targets verified`)
  }
  write('smoke.intent.ts', `import { intent, expect, mockImport } from 'intended'
import { http } from '@intendedjs/http'
import { browser } from '@intendedjs/playwright'
import { createServer } from '@intendedjs/mcp'
import { transform } from '@intendedjs/codemod'
import { createServer as httpServer } from 'node:http'
intent('installed packages work together', { uses: ['db'] }, async (_, t) => {
  expect(typeof browser).toBe('function')
  const server = createServer(process.cwd())
  await server.close()
  expect(transform("test('ok', () => {})", 'sample.test.js').changed).toBe(true)
  const app = httpServer((_, response) => { response.setHeader('content-type', 'application/json'); response.end('{"ok":true}') })
  await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve))
  t.cleanup(() => new Promise<void>((resolve, reject) => app.close(error => error ? reject(error) : resolve())))
  const address = app.address() as { port: number }
  expect((await http('http://127.0.0.1:' + address.port).get('/')).body).toEqual({ ok: true })
  const subject = await mockImport('./subject.ts', { './value.ts': { value: 42 } })
  expect(subject.answer).toBe(42)
  t.metric('answer', subject.answer)
})
`)
  write('subject.ts', "import { value } from './value.ts'\nexport const answer = value\n")
  write('value.ts', 'export const value = 0\n')
  // Compile against the installed declarations, then execute the same source through each pool.
  write('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', noEmit: true, strict: true, allowImportingTsExtensions: true }, include: ['*.ts'] }))
  node(['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'])
  write('intended.config.mjs', `export default { include: ['**/*.intent.{ts,cjs}'], limits: { db: 1 } }\n`)
  write('commonjs.intent.cjs', `const { intent, expect } = require('intended')
intent('installed CommonJS entry loads the public API', () => expect(42).toBe(42))
`)
  for (const pool of ['threads', 'processes']) {
    const output = node(['node_modules/intended/dist/cli.js', 'smoke.intent.ts', '--pool', pool, '--reporter', 'ndjson', '--repeat', '2', '--pass-rate', '1'])
    const events = output.trim().split('\n').map(line => JSON.parse(line))
    assert(events.some(event => event.type === 'run:end' && event.passed === 1 && event.failed === 0), output)
    assert.deepEqual(events.find(event => event.type === 'intent:end' && event.final)?.metrics, { answer: 42 })
    const commonjs = node(['node_modules/intended/dist/cli.js', 'commonjs.intent.cjs', '--pool', pool, '--reporter', 'compact'])
    assert(commonjs.includes('1 passed'), commonjs)
    console.log(`installed CLI: passed (${pool})`)
  }
  write('legacy.test.ts', "import { test, expect } from 'vitest'\ntest('converted from installed CLI', () => expect(2 + 2).toBe(4))\n")
  node(['node_modules/@intendedjs/codemod/dist/cli.js', 'legacy.test.ts'])
  assert(existsSync(join(dir, 'legacy.intent.ts')))
  const output = node(['node_modules/intended/dist/cli.js', 'legacy.intent.ts', '--reporter', 'compact'])
  assert(output.includes('1 passed'), output)
  console.log('installed codemod CLI: converted and ran a test')
  // Exercise the published MCP executable through its real stdio transport.
  write('mcp.mjs', `import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
for (const args of [['node_modules/@intendedjs/mcp/dist/bin.js'], ['node_modules/intended/dist/cli.js', 'mcp']]) {
const client = new Client({ name: 'package-check', version: '1.0.0' })
try {
  await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: process.cwd(), stderr: 'inherit' }))
  const { tools } = await client.listTools()
  assert(tools.some(tool => tool.name === 'run_intents'))
  const result = await client.callTool({ name: 'run_intents', arguments: { files: ['legacy.intent.ts'] } })
  assert.equal(result.isError, undefined)
  assert.equal(result.structuredContent.exitCode, 0)
} finally { await client.close() }
}
`)
  node(['mcp.mjs'])
  console.log('installed MCP CLIs: stdio handshake and test run passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
