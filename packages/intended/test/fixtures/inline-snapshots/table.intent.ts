import { intent, expect } from 'intended'

intent.each([1, 2])('row $value', ({ value }) => expect(value).toMatchInlineSnapshot())
