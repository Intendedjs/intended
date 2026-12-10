import { intent, expect } from 'intended'
import { tracePolicy, type TraceMode } from '../src/tracing.ts'

const modes: { mode: TraceMode | undefined; recordFirst: boolean; recordRetry: boolean; keepPassed: boolean }[] = [
  { mode: undefined, recordFirst: false, recordRetry: true, keepPassed: false },
  { mode: 'on-first-retry', recordFirst: false, recordRetry: true, keepPassed: false },
  { mode: true, recordFirst: true, recordRetry: true, keepPassed: false },
  { mode: 'retain-on-failure', recordFirst: true, recordRetry: true, keepPassed: false },
  { mode: 'on', recordFirst: true, recordRetry: true, keepPassed: true },
  { mode: false, recordFirst: false, recordRetry: false, keepPassed: false },
  { mode: 'off', recordFirst: false, recordRetry: false, keepPassed: false },
]

intent.each(modes)('trace mode $mode records and keeps the right attempts')
  .then('first attempts and retries keep traces according to outcome', ({ mode, recordFirst, recordRetry, keepPassed }) => {
    for (const attempt of [1, 2, 3]) {
      const record = attempt === 1 ? recordFirst : recordRetry
      for (const failed of [false, true]) {
        expect(tracePolicy(mode, attempt, failed)).toEqual({ record, keep: record && (failed || keepPassed) })
      }
    }
  })
