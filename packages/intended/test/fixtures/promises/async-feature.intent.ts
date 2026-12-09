import { intent, expect, feature } from 'intended'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
feature('users', async () => {
  const users = await Promise.resolve([{ name: 'ada' }, { name: 'bob' }])
  intent.each(users)('$name can sign in', ({ name }) => expect(name).toBeTruthy())
  feature('admins', async () => {
    await sleep(10)
    intent('an admin after an await', () => {})
  })
  intent('after starting a nested feature', () => {})
})
feature('sync', () => intent('unaffected', () => {}))
