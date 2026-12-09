import { intent, expect, feature } from 'intended'

const total = Number(process.env.TOTAL ?? 43.2)

feature('checkout', () => {
  intent('the receipt', () => {
    expect({ id: 7, total, lines: ['mug', 'tea'] }).toMatchInlineSnapshot()
    expect(`Order 7\nTotal: $${total}`).toMatchInlineSnapshot()
  })

  intent('characters a template literal must escape', () => expect('`ticks`, ${x} and \\ stay').toMatchInlineSnapshot())

  intent('an awaited value')
    .when('loading', async () => ({ value: await Promise.resolve(total) }))
    .then('it resolves to the snapshot', async ({ value }) => {
      await expect(Promise.resolve(value)).resolves.toMatchInlineSnapshot()
    })
})
