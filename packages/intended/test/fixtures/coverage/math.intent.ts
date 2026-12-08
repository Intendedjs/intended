import { intent, expect } from 'intended'
import { add, divide } from './src/math.ts'

intent('adding', () => expect(add(1, 2)).toBe(3))
intent('dividing', () => expect(divide(6, 3)).toBe(2))
