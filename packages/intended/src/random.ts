/** Seeded PRNG (mulberry32). Returns floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

export interface ManualClock {
  now(): number
  date(): Date
  /** Advances time, firing due timers in order. */
  tick(ms: number): void
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

/**
 * An injectable manual clock. Intended never patches globals: pass this to the code under test
 * (for example `new Session({ clock })`) to make time-dependent behavior deterministic.
 */
export function createClock(start = 0): ManualClock {
  let now = start
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    date: () => new Date(now),
    setTimeout(fn, ms) {
      timers.set(nextId, { at: now + Math.max(0, ms), fn })
      return nextId++
    },
    clearTimeout: (id) => void timers.delete(id),
    tick(ms) {
      const end = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!due) break
        timers.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
  }
}
