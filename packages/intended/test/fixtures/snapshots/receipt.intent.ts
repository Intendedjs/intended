import { intent, feature, expect } from 'intended'

const TOTAL = Number(process.env.TOTAL ?? 43.2)
feature('checkout', () => {
  intent('the receipt')
    .given('an order', () => ({ order: { id: 7, items: [{ sku: 'tee', qty: 2 }], total: TOTAL, at: new Date(0) } }))
    .then('it matches', ({ order }) => expect(order).toMatchSnapshot())
    .and('the text matches', ({ order }) => expect(`Order ${order.id}\nTotal: $${order.total}\n`).toMatchSnapshot('text'))
    .and('async values too', async ({ order }) => expect(Promise.resolve(order.items)).resolves.toMatchSnapshot())
})
if (!process.env.DROP) intent('markdown with fences', () => expect('```js\nx\n```').toMatchSnapshot())
