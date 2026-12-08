import type { Tools } from 'intended'

/** Prints a timing record for the test to analyze, then sleeps. */
export async function track(t: Tools, ms: number) {
  const start = Date.now()
  await new Promise((r) => setTimeout(r, ms))
  console.log(JSON.stringify({ mark: 'span', id: t.id, worker: t.worker.index, start, end: Date.now() }))
}
