import { step, type Step } from 'intended'

export type HttpResponse<T = unknown> = {
  status: number
  ok: boolean
  headers: Headers
  /** Parsed JSON when the response is JSON, otherwise the text. */
  body: T
  text: string
}

export type RequestOptions = {
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean>
  signal?: AbortSignal
}

export type HttpClient = {
  readonly baseURL: string
  get<T = unknown>(path: string, options?: RequestOptions): Promise<HttpResponse<T>>
  delete<T = unknown>(path: string, options?: RequestOptions): Promise<HttpResponse<T>>
  post<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<HttpResponse<T>>
  put<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<HttpResponse<T>>
  patch<T = unknown>(path: string, body?: unknown, options?: RequestOptions): Promise<HttpResponse<T>>
  /** A client that sends these headers on every request (shares the cookie jar). */
  with(headers: Record<string, string>): HttpClient
  /** Cookies received so far, name → value. */
  readonly cookies: ReadonlyMap<string, string>
}

/**
 * A small fetch-based client with JSON handling and a cookie jar, for service-level tests.
 * Requests are restricted to the base origin so cookies and headers stay with that service.
 * Non-2xx responses resolve normally: assert on `status`.
 */
export function http(baseURL: string, defaults: Record<string, string> = {}, jar = new Map<string, string>()): HttpClient {
  const origin = new URL(baseURL).origin
  const request = async <T>(method: string, path: string, body: unknown, options: RequestOptions = {}): Promise<HttpResponse<T>> => {
    const url = new URL(path, baseURL.endsWith('/') ? baseURL : `${baseURL}/`)
    if (url.origin !== origin) throw new Error('HTTP client requests must stay on the base origin')
    for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, String(v))
    const headers: Record<string, string> = { ...defaults, ...options.headers }
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    let payload: string | undefined
    if (body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body)
      if (typeof body !== 'string') headers['content-type'] ??= 'application/json'
    }
    const res = await fetch(url, { method, headers, redirect: 'manual', ...(payload !== undefined ? { body: payload } : {}), ...(options.signal ? { signal: options.signal } : {}) })
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const eq = pair!.indexOf('=')
      if (eq > 0) jar.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1).trim())
    }
    const text = await res.text()
    const json = (res.headers.get('content-type') ?? '').includes('json')
    return { status: res.status, ok: res.ok, headers: res.headers, text, body: (json && text ? JSON.parse(text) : text) as T }
  }
  return {
    baseURL,
    cookies: jar,
    get: (path, options) => request('GET', path, undefined, options),
    delete: (path, options) => request('DELETE', path, undefined, options),
    post: (path, body, options) => request('POST', path, body, options),
    put: (path, body, options) => request('PUT', path, body, options),
    patch: (path, body, options) => request('PATCH', path, body, options),
    with: (headers) => http(baseURL, { ...defaults, ...headers }, jar),
  }
}

/**
 * Step adding `{ api: HttpClient }` to the context.
 * `baseURL` can read the context: `api(({ app }: { app: { url: string } }) => app.url)`.
 */
export function api<In = {}>(baseURL: string | ((ctx: In) => string), headers?: Record<string, string>): Step<In, { api: HttpClient }> {
  return step('an API client', (ctx: In) => ({ api: http(typeof baseURL === 'string' ? baseURL : baseURL(ctx), headers) }))
}
