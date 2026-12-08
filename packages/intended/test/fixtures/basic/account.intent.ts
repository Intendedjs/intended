import { intent, expect, feature } from 'intended'

class Account {
  balance: number
  receipts: string[] = []
  constructor(balance: number) {
    this.balance = balance
  }
  withdraw(amount: number) {
    this.balance -= amount
    return this.balance
  }
}

intent('withdrawing cash')
  .given('an account with $100', () => ({ account: new Account(100) }))
  .when('the user withdraws $30', ({ account }) => account.withdraw(30))
  .then('the balance is $70', ({ account }) => expect(account.balance).toBe(70))
  .and('a receipt is issued', ({ account }) => {
    console.log('receipts so far:', account.receipts.length)
    expect(account.receipts).toHaveLength(1)
  })

intent('depositing cash')
  .given('an account with $10', () => ({ account: new Account(10) }))
  .when('the user deposits $5', ({ account }) => account.withdraw(-5))
  .then('the balance is $15', ({ account }) => expect(account.balance).toBe(15))

feature('Statements', () => {
  intent('a statement lists the balance', () => expect({ balance: 15, currency: 'USD' }).toEqual({ balance: 15, currency: 'USD' }))
})

intent.each([
  { a: 1, b: 2, sum: 3 },
  { a: 2, b: 2, sum: 4 },
])('adding $a and $b', (it, row) => it.then('gives $sum', () => expect(row.a + row.b).toBe(row.sum)))

intent.skip('closing an account').then('is not built yet', () => {})
intent.todo('interest accrues monthly')
