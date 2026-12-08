# @intendedjs/http

A small typed HTTP client for [Intended](../../README.md) API tests: JSON in and out, a cookie jar, and non-2xx responses that resolve normally.

```ts
import { api } from '@intendedjs/http'

intent('health check')
  .given(app)
  .and(api(({ app }: { app: { url: string } }) => app.url))
  .when('calling it', async ({ api }) => ({ res: await api.get('/health') }))
  .then('ok', ({ res }) => expect(res.status).toBe(200))
```
