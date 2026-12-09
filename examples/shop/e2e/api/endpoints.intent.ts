import { intent, feature } from 'intended'
import { api } from '@intendedjs/http'
import { expect } from '@intendedjs/playwright'
import { aUser, shop } from '../support.ts'

const e2e = { tags: ['e2e'] }
const shopApi = api(({ shop }: { shop: { url: string } }) => shop.url)

feature('API', () => {
  intent('the health check answers', e2e)
    .given(shop)
    .and(shopApi)
    .when('calling /api/health', async ({ api }) => ({ res: await api.get('/api/health') }))
    .then('it is ok', ({ res }) => expect(res).toMatchObject({ status: 200, body: { ok: true } }))

  intent('seeding validates input and refuses duplicates', e2e)
    .given(shop)
    .and(shopApi)
    .and(aUser())
    .when('creating bad and duplicate users', async ({ api, user }) => ({
      bad: await api.post('/api/users', { email: 'x@example.test', password: 'p', plan: 'gold' }),
      dup: await api.post('/api/users', user),
    }))
    .then('a bad plan is a 400', ({ bad }) => expect(bad.status).toBe(400))
    .and('a duplicate is a 409', ({ dup }) => expect(dup.status).toBe(409))

  intent('the API login sets a session cookie', e2e)
    .given(shop)
    .and(shopApi)
    .and(aUser({ plan: 'pro' }))
    .when('logging in and asking who I am', async ({ api, user }) => ({
      wrong: await api.post('/api/login', { email: user.email, password: 'nope' }),
      login: await api.post('/api/login', { email: user.email, password: user.password }),
      me: await api.get('/api/me'),
    }))
    .then('a wrong password is a 401', ({ wrong }) => expect(wrong.status).toBe(401))
    .and('the cookie identifies the user', ({ me, user }) => expect(me.body).toEqual({ email: user.email, plan: 'pro', logins: 1 }))
})
