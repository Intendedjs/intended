import { intent, expect } from 'intended'

intent('lands tails', (_, t) => expect(t.random()).toBeGreaterThanOrEqual(0.5))
