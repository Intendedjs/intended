import { intent } from 'intended'
import { aCartOfTwo, aValidTotal, checkoutRules } from './shared/checkout.ts'

intent('checking out').given(aCartOfTwo).then(aValidTotal)

checkoutRules()
