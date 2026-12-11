import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { intent, feature, expect, artifactPath } from 'intended'

/** A solid-color 320×200 PNG, so the report has a real screenshot-sized image to show. */
function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8-bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())])
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))])
}
const PNG = png(320, 200, [15, 118, 110])

feature('Checkout', () => {
  intent('a pro user gets 10% off')
    .given('a cart with $48', () => ({ cart: { items: [{ sku: 'tee', price: 48 }], plan: 'pro' } }))
    .when('checking out', ({ cart }) => ({ total: cart.items[0]!.price * 0.9 }))
    .then('the total is $43.20', ({ total }) => expect(total).toBeCloseTo(43.2))

  intent('a discount code lowers the total')
    .given('a cart with $50', () => ({ cart: { total: 50, codes: [] as string[] } }))
    .when('applying SAVE5 <script>alert(1)</script>', (_, t) => {
      console.log('applying code SAVE5')
      t.metric('durationMs<&"', t.attempt * 12.5)
      t.metric('resource'.repeat(40), 1)
      const file = artifactPath(t, 'screenshot.png')
      writeFileSync(file, PNG)
      t.attach('screenshot', file, 'image/png')
      return { receipt: { total: 50, discount: 0, lines: ['tee $50'] } }
    })
    .then('the receipt shows the discount', ({ receipt }) => expect(receipt).toEqual({ total: 45, discount: 5, lines: ['tee $50', 'SAVE5 -$5'] }))
    .and('the total is $45', ({ receipt }) => expect(receipt.total).toBe(45))

  intent('payment succeeds on retry')
    .when('paying', (_, t) => {
      if (t.attempt === 1) throw new Error('gateway timeout')
    })
    .then('it is paid', () => {})
})

intent.skip('gift cards', () => {})
intent.todo('store credit')
