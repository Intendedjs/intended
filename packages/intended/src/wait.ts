import { setInterval, clearInterval, setTimeout, clearTimeout } from 'node:timers'

// Captured at import, before t.clock can fake node:timers: polling keeps real time.
const timers = { setInterval, clearInterval, setTimeout, clearTimeout }

/** A timeout in ms, or options. `message` prefixes the error a timeout rejects with, as in Vitest. */
export type WaitOptions = number | { timeout?: number; interval?: number; message?: string }

/**
 * Calls `callback` every `interval` ms until it settles: `until` false waits for it to stop throwing (vi.waitFor),
 * true for a truthy value, failing at the first throw (vi.waitUntil). One call at a time, even when it is async.
 * Rejects with the last error, or a timeout error, after `timeout` ms, and with the signal's reason on abort.
 */
export function poll<T>(callback: () => T | PromiseLike<T>, options: WaitOptions | undefined, until: boolean, signal: AbortSignal): Promise<Awaited<T>> {
  return new Promise((resolve, reject) => {
    const { timeout = 1000, interval = 50, message } = typeof options === 'number' ? { timeout: options } : options ?? {}
    if (!Number.isFinite(timeout) || timeout < 0 || !Number.isFinite(interval) || interval < 0) {
      reject(new RangeError('polling timeout and interval must be finite nonnegative numbers'))
      return
    }
    let settled = false
    let pending = false
    let lastError: unknown
    const finish = () => {
      if (settled) return false
      settled = true
      timers.clearTimeout(deadline)
      timers.clearInterval(timer)
      signal.removeEventListener('abort', abort)
      return true
    }
    const fail = (error: unknown) => {
      if (settled) return
      const reason = error || new Error(until ? 'Timed out in waitUntil!' : 'Timed out in waitFor!')
      if (message && reason instanceof Error) {
        try {
          const original = reason.message
          reason.message = `${message}: ${original}`
          if (reason.stack) reason.stack = reason.stack.replace(original, reason.message)
        } catch {
          // A read-only message keeps its original text.
        }
      }
      if (finish()) reject(reason)
    }
    const abort = () => { if (finish()) reject(signal.reason) }
    const failed = (error: unknown) => {
      pending = false
      if (until) fail(error)
      else lastError = error
    }
    const check = () => {
      if (settled || pending) return
      pending = true
      try {
        Promise.resolve(callback()).then((value) => {
          pending = false
          if ((!until || value) && finish()) resolve(value as Awaited<T>)
        }, failed)
      } catch (error) {
        failed(error)
      }
    }
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    const deadline = timers.setTimeout(() => fail(lastError), timeout)
    const timer = timers.setInterval(check, interval)
    check()
  })
}
