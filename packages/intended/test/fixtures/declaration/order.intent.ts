import { intent } from 'intended'
const b = intent('out of order').when('acting', () => {}) as unknown as { given(t: string, f: () => void): void }
b.given('too late', () => {})
