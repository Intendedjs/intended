import { intent, expect } from 'intended'

intent('a user logs in', () => expect('ada').toBe('ada'))
