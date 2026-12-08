import { intent } from 'intended'
for (let i = 1; i <= 7; i++) intent(`numbered ${i}`, () => {})
