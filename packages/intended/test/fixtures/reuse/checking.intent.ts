import { intent, expect } from 'intended'
import { aFundedCustomer, aHealthyAccount, accountRules } from './shared/setup.ts'

accountRules('checking')

intent('a rich customer is not healthy')
  .given(aFundedCustomer)
  .and('a fortune', () => ({ balance: 1000 }))
  .then('the customer is ada', ({ customer }) => expect(customer.name).toBe('ada'))
  .and(aHealthyAccount)
