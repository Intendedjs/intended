import { intent, feature } from 'intended'
intent('fast one', { tags: ['fast'] }, () => {})
intent('slow one', { tags: ['slow'] }, () => {})
intent('db one', { tags: ['slow', 'db'] }, () => {})
intent('untagged', () => {})
feature('Billing', () => {
  intent('charges a card', () => {})
  intent('refunds a card', () => {})
})
intent.skip('skipped one', () => {})
intent.todo('todo one')
