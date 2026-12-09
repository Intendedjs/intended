import { execFile } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { intent, feature, expect, step, type Tools } from 'intended'
import { removeDir } from '../../intended/test/helpers.ts'
import { checkLicense, signLicense } from '../src/license.ts'

const pem = (k: ReturnType<typeof generateKeyPairSync>['privateKey']) => k.export({ type: k.type === 'private' ? 'pkcs8' : 'spki', format: 'pem' }) as string

/** A signing pair made for the test, standing in for the issuer's. */
const aKeyPair = step('an issuer key pair', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { secret: pem(privateKey), pub: pem(publicKey) }
})

/** Swaps one character in the middle of `s` for another one. */
const tamper = (s: string, at: number) => s.slice(0, at) + (s[at] === 'A' ? 'B' : 'A') + s.slice(at + 1)

feature('Intended Pro licenses', () => {
  intent('a signed key checks out offline with everything it says')
    .given(aKeyPair)
    .when('issuing a key for a team of 5 until the end of 2027', ({ secret }) => ({ key: signLicense({ name: 'Acme Ltd', email: 'dev@acme.test', seats: 5, issued: '2026-12-09', expires: '2027-12-31' }, secret) }))
    .then('it has the IPRO1 format', ({ key }) => expect(key).toMatch(/^IPRO1-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/))
    .and('it is valid, with its fields', ({ key, pub }) =>
      expect(checkLicense(key, pub, new Date('2027-06-01'))).toEqual({
        ok: true,
        license: { v: 1, id: expect.stringMatching(/^[A-Za-z0-9_-]{8}$/), name: 'Acme Ltd', email: 'dev@acme.test', plan: 'pro', seats: 5, issued: '2026-12-09', expires: '2027-12-31' },
      }),
    )
    .and('spaces and line breaks from pasting do not matter', ({ key, pub }) => expect(checkLicense(`  ${key.slice(0, 30)}\n${key.slice(30)} \n`, pub).ok).toBe(true))

  intent('a key holds through its last day anywhere on Earth, and then expires')
    .given(aKeyPair)
    .when('issuing a key that ends on 2027-12-31', ({ secret }) => ({ key: signLicense({ name: 'Ada', expires: '2027-12-31' }, secret) }))
    .then('the last day is still valid, even where it is still the 31st (UTC-12)', ({ key, pub }) => expect(checkLicense(key, pub, new Date('2028-01-01T11:00:00Z')).ok).toBe(true))
    .and('after that it says when it expired, and keeps the license so the status can name it', ({ key, pub }) =>
      expect(checkLicense(key, pub, new Date('2028-01-01T15:00:00Z'))).toMatchObject({ ok: false, reason: 'This license expired on 2027-12-31. Renew it to keep Intended Pro.', license: { name: 'Ada' } }),
    )
    .and('a key without an end date never expires', ({ secret, pub }) => expect(checkLicense(signLicense({ name: 'Ada' }, secret), pub, new Date('2099-01-01')).ok).toBe(true))

  intent('a changed, foreign or made-up key is refused')
    .given(aKeyPair)
    .and('a genuine key', ({ secret }) => ({ key: signLicense({ name: 'Ada', seats: 1 }, secret) }))
    .when('checking altered and invented keys', ({ key, pub }) => {
      const other = pem(generateKeyPairSync('ed25519').privateKey)
      const [payload] = key.slice(6).split('.')
      // A payload rewritten to give more seats, with the old signature.
      const moreSeats = Buffer.from(Buffer.from(payload!, 'base64url').toString().replace('"seats":1', '"seats":500')).toString('base64url')
      return {
        reasons: [
          checkLicense(tamper(key, 20), pub),
          checkLicense(tamper(key, key.length - 5), pub),
          checkLicense(`IPRO1-${moreSeats}.${key.split('.')[1]}`, pub),
          checkLicense(signLicense({ name: 'Ada' }, other), pub),
        ].map((c) => (c.ok ? 'accepted' : c.reason)),
        junk: [checkLicense('hello', pub), checkLicense('', pub), checkLicense('IPRO1-abc', pub)].map((c) => (c.ok ? 'accepted' : c.reason)),
      }
    })
    .then('a changed payload or signature, or a key from another issuer, is not valid', ({ reasons }) => expect(new Set(reasons)).toEqual(new Set(['This license key is not valid. Check that it was copied whole.'])))
    .and('anything not shaped like a key says what a key looks like', ({ junk }) => expect(new Set(junk)).toEqual(new Set(['This is not an Intended license key. Keys start with IPRO1-.'])))

  intent('issuing refuses bad input instead of signing it')
    .given(aKeyPair)
    .when('signing with a bad date and an empty name', ({ secret }) => ({
      errors: [() => signLicense({ name: 'Ada', expires: '31/12/2027' }, secret), () => signLicense({ name: '  ' }, secret)].map((f) => {
        try {
          f()
          return 'signed'
        } catch (err) {
          return (err as Error).message
        }
      }),
    }))
    .then('each says why', ({ errors }) => expect(errors).toEqual(['dates are YYYY-MM-DD, got "31/12/2027"', 'a license needs a name']))

  intent('the issuer script makes a key pair and signs keys the extension accepts')
    .given('an empty folder for the issuer', (_: unknown, t: Tools) => {
      const dir = mkdtempSync(join(tmpdir(), 'intended-license-'))
      t.cleanup(() => removeDir(dir))
      return { dir }
    })
    .when('running keygen, then sign', async ({ dir }) => {
      const script = fileURLToPath(new URL('../scripts/license.ts', import.meta.url))
      const run = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args])
      const keygen = (await run('keygen', dir)).stdout
      const pub = keygen.slice(keygen.indexOf('-----BEGIN PUBLIC KEY-----'))
      writeFileSync(join(dir, 'public.pem'), pub)
      const key = (await run('sign', '--key', join(dir, 'license-signing-key.pem'), '--name', 'Ada', '--seats', '3')).stdout.trim()
      const again = await run('keygen', dir).catch((err: Error & { stderr: string }) => err.stderr)
      return { pub, key, again }
    })
    .then('the signed key checks out against the printed public key', ({ key, pub }) => expect(checkLicense(key, pub)).toMatchObject({ ok: true, license: { name: 'Ada', seats: 3 } }))
    .and('keygen will not overwrite a key pair, which would void every key issued', ({ again }) => expect(again).toContain('a new pair voids every license issued with it'))
})
