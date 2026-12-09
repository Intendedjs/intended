// Issues Intended Pro license keys. The private key stays with the issuer: never commit it or put it in a build.
//
//   node scripts/license.ts keygen <dir>        writes <dir>/license-signing-key.pem and prints the public key for
//                                               src/license-key.ts (only when starting over: it voids every key issued)
//   node scripts/license.ts sign --key <pem> --name "Ada Lovelace" [--email ada@example.com] [--seats 5] [--expires 2027-12-31]
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { signLicense } from '../src/license.ts'

const [command, ...rest] = process.argv.slice(2)
if (command === 'keygen') {
  const file = join(rest[0] ?? '.', 'license-signing-key.pem')
  if (existsSync(file)) throw new Error(`${file} exists; a new pair voids every license issued with it`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  console.log(`private key: ${file} (back it up somewhere safe)\npublic key, for src/license-key.ts:\n${publicKey.export({ type: 'spki', format: 'pem' })}`)
} else if (command === 'sign') {
  const { values } = parseArgs({ args: rest, options: { key: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, seats: { type: 'string' }, expires: { type: 'string' } } })
  if (!values.key || !values.name) throw new Error('sign needs --key <pem> and --name <licensee>')
  const seats = values.seats ? Number(values.seats) : undefined
  if (seats !== undefined && !(Number.isInteger(seats) && seats > 0)) throw new Error(`--seats is a positive whole number, got "${values.seats}"`)
  console.log(signLicense({ name: values.name, ...(values.email ? { email: values.email } : {}), ...(seats ? { seats } : {}), ...(values.expires ? { expires: values.expires } : {}) }, readFileSync(values.key, 'utf8')))
} else {
  console.error('usage: node scripts/license.ts keygen <dir> | sign --key <pem> --name <licensee> [--email <email>] [--seats <n>] [--expires YYYY-MM-DD]')
  process.exitCode = 2
}
