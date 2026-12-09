// Intended Pro license keys: `IPRO1-<payload>.<signature>`, where the payload is base64url JSON and the signature is
// Ed25519 over the payload text. Checked offline against the public key in license-key.ts; issued with
// scripts/license.ts and the private key, which never leaves the issuer.
import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto'

export interface License {
  v: 1
  /** Short random ID, to find a license in the issuer's records. */
  id: string
  /** Who it is licensed to: a person or a company. */
  name: string
  email?: string
  plan: 'pro'
  seats: number
  /** Issue date, `YYYY-MM-DD`. */
  issued: string
  /** Last valid day, `YYYY-MM-DD`; none for a perpetual license. */
  expires?: string
}

export type LicenseCheck = { ok: true; license: License } | { ok: false; reason: string; license?: License }

const FORMAT = /^IPRO1-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Is `key` a genuine, current Intended Pro license? Whitespace and line breaks from pasting are ignored. */
export function checkLicense(key: string, publicKeyPem: string, now = new Date()): LicenseCheck {
  const m = FORMAT.exec(key.replace(/\s+/g, ''))
  if (!m) return { ok: false, reason: 'This is not an Intended license key. Keys start with IPRO1-.' }
  const [, payload, signature] = m as unknown as [string, string, string]
  let genuine = false
  try {
    genuine = verify(null, Buffer.from(payload), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64url'))
  } catch {
    genuine = false
  }
  if (!genuine) return { ok: false, reason: 'This license key is not valid. Check that it was copied whole.' }
  const license = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as License
  if (license.v !== 1 || license.plan !== 'pro') return { ok: false, reason: 'This license key needs a newer version of the extension. Update it, then enter the key again.' }
  // Valid through the whole of its last day, wherever the user is.
  if (license.expires && now.getTime() > Date.parse(`${license.expires}T23:59:59.999Z`) + 14 * 3600_000)
    return { ok: false, reason: `This license expired on ${license.expires}. Renew it to keep Intended Pro.`, license }
  return { ok: true, license }
}

/** Issues a key. `fields.issued` defaults to today, `seats` to 1; `id` is random. */
export function signLicense(fields: { name: string; email?: string; seats?: number; issued?: string; expires?: string }, privateKeyPem: string): string {
  for (const day of [fields.issued, fields.expires]) if (day !== undefined && !DAY.test(day)) throw new Error(`dates are YYYY-MM-DD, got "${day}"`)
  if (!fields.name.trim()) throw new Error('a license needs a name')
  const license: License = {
    v: 1,
    id: randomBytes(6).toString('base64url'),
    name: fields.name.trim(),
    ...(fields.email ? { email: fields.email } : {}),
    plan: 'pro',
    seats: fields.seats ?? 1,
    issued: fields.issued ?? new Date().toISOString().slice(0, 10),
    ...(fields.expires ? { expires: fields.expires } : {}),
  }
  const payload = Buffer.from(JSON.stringify(license)).toString('base64url')
  return `IPRO1-${payload}.${sign(null, Buffer.from(payload), createPrivateKey(privateKeyPem)).toString('base64url')}`
}
