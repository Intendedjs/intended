import { intent, step, steps, expect, type IntentStart } from 'intended'

export const anAccount = (balance: number) => step(`an account with $${balance}`, () => ({ balance }))

export const aFundedCustomer = steps('a funded customer', (it) =>
  it
    .given('a customer', () => ({ customer: { name: 'ada' } }))
    .and(anAccount(10))
    .and('a deposit of 5', ({ balance }) => ({ balance: balance + 5 })),
)

export const aHealthyAccount = steps('a healthy account', (it: IntentStart<{ balance: number }>) =>
  it.then('the balance is positive', ({ balance }) => expect(balance).toBeGreaterThan(0)).and('the balance is under 100', ({ balance }) => expect(balance).toBeLessThan(100)),
)

export const accountRules = (kind: string) => {
  intent(`${kind}: a deposit adds up`)
    .given(aFundedCustomer)
    .when('depositing 5', ({ balance }) => ({ balance: balance + 5 }))
    .then('the balance is 20', ({ balance }) => expect(balance).toBe(20))
    .and(aHealthyAccount)
}
