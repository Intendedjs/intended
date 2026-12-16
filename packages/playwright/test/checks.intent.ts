import { intent, expect } from 'intended'
import { judge, sameOrigin, withPage, type ChecksOption, type Problem } from '../src/checks.ts'

const pageUrl = 'http://127.0.0.1:4000/cart'
const own = 'http://127.0.0.1:4000'
const third = 'http://localhost:4000'
const response = (url: string, status: number, image = false, navigation = false): Problem => ({ kind: 'response', method: 'POST', url, status, image, navigation })
const failed = (url: string, image = false, navigation = false): Problem => ({ kind: 'requestfailed', method: 'GET', url, failure: 'net::ERR_FAILED', image, navigation })

const cases: { title: string; problem: Problem; page?: string; checks?: ChecksOption; allow?: Array<string | RegExp>; line: string | null }[] = [
  { title: 'own console errors fail', problem: { kind: 'console', text: 'own bug', source: `${own}/app.js` }, line: 'console error: own bug' },
  { title: 'own exceptions fail', problem: { kind: 'exception', message: 'own bug', source: `${own}/app.js` }, line: 'exception: own bug' },
  { title: 'own 500 responses fail', problem: response(`${own}/api/orders`, 500), line: `500 POST ${own}/api/orders` },
  { title: 'own non-image 404 responses are ignored', problem: response(`${own}/favicon.ico`, 404), line: null },
  { title: 'status4xx includes own 404 responses', problem: response(`${own}/api/orders`, 404), checks: { status4xx: true }, line: `404 POST ${own}/api/orders` },
  { title: 'own broken images fail', problem: response(`${own}/logo.png`, 404, true), line: `broken image: ${own}/logo.png (404)` },
  { title: 'own 500 images use the broken image message', problem: response(`${own}/logo.png`, 500, true), line: `broken image: ${own}/logo.png (500)` },
  { title: 'third-party 500 responses are ignored', problem: response(`${third}/api/orders`, 500), line: null },
  { title: 'thirdParty includes third-party 500 responses', problem: response(`${third}/api/orders`, 500), checks: { thirdParty: true }, line: `500 POST ${third}/api/orders` },
  { title: 'third-party broken images are ignored', problem: response(`${third}/logo.png`, 404, true), line: null },
  { title: 'thirdParty includes third-party broken images', problem: response(`${third}/logo.png`, 404, true), checks: { thirdParty: true }, line: `broken image: ${third}/logo.png (404)` },
  { title: 'thirdParty alone still ignores non-image 404 responses', problem: response(`${third}/favicon.ico`, 404), checks: { thirdParty: true }, line: null },
  { title: 'both opt-ins include third-party 404 responses', problem: response(`${third}/api/orders`, 404), checks: { thirdParty: true, status4xx: true }, line: `404 POST ${third}/api/orders` },
  { title: 'navigation 500 responses fail from about:blank', problem: response(`${own}/api/orders`, 500, false, true), page: 'about:blank', line: `500 POST ${own}/api/orders` },
  { title: 'aborted images are ignored', problem: { kind: 'requestfailed', method: 'GET', url: `${own}/logo.png`, failure: 'net::ERR_ABORTED', image: true, navigation: false }, line: null },
  { title: 'aborted navigations are ignored', problem: { kind: 'requestfailed', method: 'GET', url: `${own}/next`, failure: 'net::ERR_ABORTED', image: false, navigation: true }, line: null },
  { title: 'console errors from opaque sources count as own', problem: { kind: 'console', text: 'own bug', source: 'webpack-internal:///./src/app.js' }, line: 'console error: own bug' },
  { title: 'exceptions from opaque sources count as own', problem: { kind: 'exception', message: 'own bug', source: 'webpack-internal:///./src/app.js' }, line: 'exception: own bug' },
  { title: 'CORS console diagnostics are left to the network rules', problem: { kind: 'console', text: `Access to fetch at '${third}/api/orders' from origin '${own}' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.`, source: pageUrl }, line: null },
  { title: 'file pages own their file images', problem: response('file:///tmp/logo.png', 404, true), page: 'file:///tmp/cart.html', line: 'broken image: file:///tmp/logo.png (404)' },
  { title: 'resource console errors leave classification to the network rules', problem: { kind: 'console', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)', source: `${own}/favicon.ico` }, line: null },
  { title: 'resource console errors are ignored even in strict mode', problem: { kind: 'console', text: 'Failed to load resource: net::ERR_FAILED', source: `${third}/logo.png` }, checks: { thirdParty: true, status4xx: true }, line: null },
  { title: 'third-party console errors are ignored', problem: { kind: 'console', text: 'analytics bug', source: `${third}/analytics.js` }, line: null },
  { title: 'thirdParty includes third-party console errors', problem: { kind: 'console', text: 'analytics bug', source: `${third}/analytics.js` }, checks: { thirdParty: true }, line: 'console error: analytics bug' },
  { title: 'third-party exceptions are ignored', problem: { kind: 'exception', message: 'analytics bug', source: `${third}/analytics.js` }, line: null },
  { title: 'thirdParty includes third-party exceptions', problem: { kind: 'exception', message: 'analytics bug', source: `${third}/analytics.js` }, checks: { thirdParty: true }, line: 'exception: analytics bug' },
  { title: 'console errors without a source fail', problem: { kind: 'console', text: 'own bug' }, line: 'console error: own bug' },
  { title: 'console errors with an empty source fail', problem: { kind: 'console', text: 'own bug', source: '' }, line: 'console error: own bug' },
  { title: 'exceptions without a source fail', problem: { kind: 'exception', message: 'own bug' }, line: 'exception: own bug' },
  { title: 'a string allow entry matches console text anywhere', problem: { kind: 'console', text: 'Warning: ResizeObserver loop' }, allow: ['ResizeObserver'], line: null },
  { title: 'a string allow entry matches exception messages', problem: { kind: 'exception', message: 'ResizeObserver loop' }, allow: ['ResizeObserver'], line: null },
  { title: 'a regexp allow entry matches request URLs', problem: response(`${own}/favicon.ico`, 500), allow: [/favicon/], line: null },
  { title: 'failed own images fail', problem: failed(`${own}/logo.png`, true), line: `broken image: ${own}/logo.png (net::ERR_FAILED)` },
  { title: 'failed own navigations fail from about:blank', problem: failed(`${own}/cart`, false, true), page: 'about:blank', line: `failed request: GET ${own}/cart (net::ERR_FAILED)` },
  { title: 'failed own non-image requests are ignored', problem: failed(`${own}/api/orders`), line: null },
  { title: 'failed third-party requests are ignored', problem: failed(`${third}/api/orders`), line: null },
  { title: 'thirdParty includes failed requests', problem: failed(`${third}/api/orders`), checks: { thirdParty: true }, line: `failed request: GET ${third}/api/orders (net::ERR_FAILED)` },
  { title: 'allow suppresses failed requests', problem: failed(`${own}/favicon.png`, true), allow: [/favicon/], line: null },
  { title: 'successful images are ignored', problem: response(`${own}/logo.png`, 200, true), line: null },
]

for (const { title, problem, page = pageUrl, checks = true, allow = [], line } of cases) {
  intent(title)
    .then('the problem has the expected failure line', () => expect(judge(problem, page, checks, allow)).toBe(line))
}

intent('checks false suppresses every kind of problem')
  .then('all classifications are disabled', () => {
    for (const { problem } of cases) expect(judge(problem, pageUrl, false, [])).toBe(null)
  })

intent('allow regexps with state behave the same on each call')
  .then('global and sticky patterns keep matching', () => {
    for (const pattern of [/own/g, /own/y]) {
      const problem: Problem = { kind: 'console', text: 'own bug' }
      expect(judge(problem, pageUrl, true, [pattern])).toBe(null)
      expect(judge(problem, pageUrl, true, [pattern])).toBe(null)
      expect(pattern.lastIndex).toBe(0)
    }
  })

intent('sameOrigin compares valid origins and handles file and blank pages')
  .then('only matching non-opaque origins or two file URLs match', () => {
    expect(sameOrigin(`${own}/app.js`, pageUrl)).toBe(true)
    expect(sameOrigin(`${third}/app.js`, pageUrl)).toBe(false)
    expect(sameOrigin('https://127.0.0.1:4000/app.js', pageUrl)).toBe(false)
    expect(sameOrigin('http://127.0.0.1:4001/app.js', pageUrl)).toBe(false)
    expect(sameOrigin('file:///tmp/a.html', 'file:///elsewhere/b.png')).toBe(true)
    expect(sameOrigin('about:blank', 'about:blank')).toBe(false)
    expect(sameOrigin('data:text/plain,a', 'file:///tmp/a.html')).toBe(false)
    expect(sameOrigin('invalid', pageUrl)).toBe(false)
  })

const pageCases: { title: string; problem: Problem; page?: string; line: string; expected: string }[] = [
  { title: 'console lines name their page', problem: { kind: 'console', text: 'own bug' }, line: 'console error: own bug', expected: `console error: own bug (on ${pageUrl})` },
  { title: 'navigation response lines already name their page', problem: response(`${own}/next`, 500, false, true), line: `500 POST ${own}/next`, expected: `500 POST ${own}/next` },
  { title: 'navigation request failures already name their page', problem: failed(`${own}/next`, false, true), line: `failed request: GET ${own}/next (net::ERR_FAILED)`, expected: `failed request: GET ${own}/next (net::ERR_FAILED)` },
  { title: 'non-navigation response lines name their page', problem: response(`${own}/api/orders`, 500), line: `500 POST ${own}/api/orders`, expected: `500 POST ${own}/api/orders (on ${pageUrl})` },
  { title: 'about:blank adds no page suffix', problem: { kind: 'console', text: 'own bug' }, page: 'about:blank', line: 'console error: own bug', expected: 'console error: own bug' },
  { title: 'an empty page adds no page suffix', problem: { kind: 'console', text: 'own bug' }, page: '', line: 'console error: own bug', expected: 'console error: own bug' },
]

for (const { title, problem, page = pageUrl, line, expected } of pageCases) {
  intent(title)
    .then('the line has the expected page suffix', () => expect(withPage(line, problem, page)).toBe(expected))
}
