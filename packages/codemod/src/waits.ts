/** Captured real timers bound retries, even when a callback never settles. */
export function waitHelper(name: string, typed: boolean): string {
  const type = (text: string) => typed ? `: ${text}` : ''
  return `const ${name} = (() => {
  const { setTimeout, clearTimeout, setInterval, clearInterval } = process.getBuiltinModule('node:timers')
  return ${typed ? '<T,>' : ''}(callback${type('() => T | PromiseLike<T>')}, options${type('number | { timeout?: number; interval?: number; message?: string } | undefined')}, until${type('boolean')}, signal${type('AbortSignal')})${type('Promise<T>')} => new Promise((resolve, reject) => {
    const { timeout = 1000, interval = 50, message } = typeof options === 'number' ? { timeout: options } : options ?? {}
    if (!Number.isFinite(timeout) || timeout < 0 || !Number.isFinite(interval) || interval < 0) {
      reject(new RangeError('polling timeout and interval must be finite nonnegative numbers'))
      return
    }
    let settled = false
    let pending = false
    let lastError${type('unknown')}
    let deadline${type('ReturnType<typeof setTimeout> | undefined')}
    let timer${type('ReturnType<typeof setInterval> | undefined')}
    const finish = () => {
      if (settled) return false
      settled = true
      clearTimeout(deadline)
      clearInterval(timer)
      signal.removeEventListener('abort', abort)
      return true
    }
    const fail = (error${type('unknown')}) => {
      if (settled) return
      const reason = error || new Error(until ? 'Timed out in waitUntil!' : 'Timed out in waitFor!')
      if (message && reason instanceof Error) {
        try {
          const original = reason.message
          reason.message = message + ': ' + original
          if (reason.stack) reason.stack = reason.stack.replace(original, reason.message)
        } catch { /* Read-only error messages keep their original text. */ }
      }
      if (finish()) reject(reason)
    }
    const abort = () => { if (finish()) reject(signal.reason) }
    const failed = (error${type('unknown')}) => {
      pending = false
      if (until) fail(error)
      else lastError = error
    }
    const check = () => {
      if (settled || pending) return
      pending = true
      try {
        Promise.resolve(callback()).then(value => {
          pending = false
          if ((!until || value) && finish()) resolve(value)
        }, failed)
      } catch (error) { failed(error) }
    }
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    deadline = setTimeout(() => fail(lastError), timeout)
    timer = setInterval(check, interval)
    check()
  })
})()`
}
