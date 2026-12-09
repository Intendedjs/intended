import { inspect } from 'node:util'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Redact = (key: string, value: unknown) => unknown

const SECRET_KEY = /passw(or)?d|passphrase|secret|token|api[-_]?key|authorization|cookie|credential/i
// `pass` only as a whole segment (`pass`, `db_pass`, `dbPass`), so `passes` and `bypass` stay visible.
const isSecret = (key: string) => SECRET_KEY.test(key) || /(^|[_-])pass$/i.test(key) || /[a-z0-9]Pass$/.test(key)
const REDACTED = '[redacted]'

/** Escapes text for HTML and XML. */
export const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' }[c]};`)

const LIMITS = { depth: 4, keys: 30, items: 50, string: 200, total: 8_000 }

/** One-line, human-readable rendering for messages. */
export function short(value: unknown): string {
  return inspect(value, { depth: 3, breakLength: Infinity, maxArrayLength: 20, maxStringLength: 200, compact: true })
}

/** Multi-line, key-sorted rendering used as diff input, so each property sits on its own line. */
export function pretty(value: unknown): string {
  return inspect(value, { depth: 8, compact: false, sorted: true, breakLength: 80, maxArrayLength: 200, maxStringLength: 2_000 })
}

/**
 * Bounded, JSON-safe snapshot of an arbitrary value for the event stream.
 * Class instances get a `$type` key, cycles become "[Circular]", secrets are redacted.
 */
export function snapshot(value: unknown, redact?: Redact): Json {
  const seen = new WeakSet<object>()
  let budget = LIMITS.total

  const walk = (v: unknown, depth: number): Json => {
    if (budget <= 0) return '…'
    if (v === null || typeof v === 'boolean') return v
    if (v === undefined) return '[undefined]'
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
    if (typeof v === 'bigint') return `${v}n`
    if (typeof v === 'symbol') return v.toString()
    if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`
    if (typeof v === 'string') {
      budget -= v.length
      return v.length > LIMITS.string ? `${v.slice(0, LIMITS.string)}… (${v.length} chars)` : v
    }
    const obj = v as object
    if (seen.has(obj)) return '[Circular]'
    if (obj instanceof Date) return obj.toISOString()
    if (obj instanceof RegExp) return obj.toString()
    if (obj instanceof Error) return { $type: obj.name, message: obj.message }
    if (ArrayBuffer.isView(obj)) return `[${obj.constructor.name} ${obj.byteLength} bytes]`
    const type = typeName(obj)
    if (depth >= LIMITS.depth) return type ? `[${type}]` : Array.isArray(obj) ? `[Array(${obj.length})]` : '[Object]'
    seen.add(obj)
    try {
      if (Array.isArray(obj)) {
        const out = obj.slice(0, LIMITS.items).map((x) => walk(x, depth + 1))
        if (obj.length > LIMITS.items) out.push(`… ${obj.length - LIMITS.items} more`)
        return out
      }
      if (obj instanceof Map) return { $type: 'Map', entries: walk([...obj.entries()], depth) }
      if (obj instanceof Set) return { $type: 'Set', values: walk([...obj.values()], depth) }
      const out: Record<string, Json> = type ? { $type: type } : {}
      // Class instances: skip `_private` fields and methods; they are noise in a diagnosis.
      const keys = type
        ? Object.keys(obj).filter((k) => !k.startsWith('_') && typeof (obj as Record<string, unknown>)[k] !== 'function')
        : Object.keys(obj)
      // A service object (only other class instances inside, like a Playwright Page) says nothing useful: name it.
      if (type && keys.length && keys.every((k) => { const x = (obj as Record<string, unknown>)[k]; return typeof x === 'object' && x !== null && typeName(x) !== undefined })) return `[${type}]`
      for (const key of keys.slice(0, LIMITS.keys)) {
        budget -= key.length
        let item: unknown
        try {
          item = (obj as Record<string, unknown>)[key]
        } catch {
          item = '[Getter threw]'
        }
        if (isSecret(key)) item = REDACTED
        if (redact) item = redact(key, item)
        out[key] = item === REDACTED ? REDACTED : walk(item, depth + 1)
      }
      if (keys.length > LIMITS.keys) out['…'] = `${keys.length - LIMITS.keys} more keys`
      return out
    } finally {
      seen.delete(obj)
    }
  }
  return walk(value, 0)
}

function typeName(obj: object): string | undefined {
  const proto = Object.getPrototypeOf(obj)
  if (proto === null || proto === Object.prototype || Array.isArray(obj)) return undefined
  // Bundlers and SDKs often prefix internal class names with "_"; show the public name.
  return (proto?.constructor?.name || 'Object').replace(/^_+/, '')
}

/** Renders a snapshot back into a compact, inspect-like line: `Account { balance: 100 }`. */
export function renderSnapshot(json: Json, max = 400): string {
  const render = (v: Json): string => {
    // Markers like "[Page]" or "[Circular]" read better unquoted.
    if (typeof v === 'string') return /^\[[^\]"]*\]$/.test(v) ? v : JSON.stringify(v)
    if (v === null || typeof v !== 'object') return String(v)
    if (Array.isArray(v)) return `[${v.map(render).join(', ')}]`
    const { $type, ...rest } = v
    const body = Object.entries(rest).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${render(x)}`)
    const inner = body.length ? `{ ${body.join(', ')} }` : '{}'
    return typeof $type === 'string' ? `${$type} ${inner}` : inner
  }
  const out = render(json)
  return out.length > max ? `${out.slice(0, max)}…` : out
}
