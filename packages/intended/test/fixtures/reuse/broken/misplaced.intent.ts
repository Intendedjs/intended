import { intent, steps } from 'intended'

const checks = steps('checks', (it) => it.then('ok', () => {}))
// @ts-expect-error - deliberately misplaced
intent('misplaced').given(checks)
