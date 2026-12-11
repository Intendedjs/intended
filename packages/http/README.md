# @intendedjs/http

A small typed HTTP client for [Intended](https://intendedjs.com/) API tests: JSON in and out, a cookie jar, and non-2xx responses that resolve normally.

Requests stay on the configured base origin (scheme, hostname and port). Absolute URLs on that origin work; URLs targeting another origin are rejected before cookies or headers are sent. Create a separate client for another service. Redirects are returned without following them.

```ts
import { api } from '@intendedjs/http'

intent('health check')
  .given(app)
  .and(api(({ app }: { app: { url: string } }) => app.url))
  .when('calling it', async ({ api }) => ({ res: await api.get('/health') }))
  .then('ok', ({ res }) => expect(res.status).toBe(200))
```
