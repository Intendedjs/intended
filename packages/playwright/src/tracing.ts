export type TraceMode = boolean | 'on' | 'retain-on-failure' | 'on-first-retry' | 'off'

export function tracePolicy(mode: TraceMode = 'on-first-retry', attempt: number, failed: boolean): { record: boolean; keep: boolean } {
  const record = mode === true || mode === 'on' || mode === 'retain-on-failure' || (mode === 'on-first-retry' && attempt > 1)
  return { record, keep: record && (mode === 'on' || failed) }
}
