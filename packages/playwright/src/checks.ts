export type ChecksOption = boolean | { status4xx?: boolean; thirdParty?: boolean }

export type Problem =
  | { kind: 'console'; text: string; source?: string }
  | { kind: 'exception'; message: string; source?: string }
  | { kind: 'response'; method: string; url: string; status: number; image: boolean; navigation: boolean }
  | { kind: 'requestfailed'; method: string; url: string; failure: string; image: boolean; navigation: boolean }

export function withPage(line: string, problem: Problem, pageUrl: string): string {
  if (!pageUrl || pageUrl === 'about:blank') return line
  if ((problem.kind === 'response' || problem.kind === 'requestfailed') && problem.navigation) return line
  return `${line} (on ${pageUrl})`
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    const left = new URL(a)
    const right = new URL(b)
    if (left.protocol === 'file:' && right.protocol === 'file:') return true
    return left.origin !== 'null' && left.origin === right.origin
  } catch {
    return false
  }
}

/** Whether a URL has a real origin to compare. Opaque sources such as webpack-internal:// count as the page's own. */
function hasOrigin(url: string): boolean {
  try {
    const { protocol, origin } = new URL(url)
    return protocol === 'file:' || origin !== 'null'
  } catch {
    return false
  }
}

export function matchesAllow(text: string, allow: Array<string | RegExp>): boolean {
  return allow.some((pattern) => typeof pattern === 'string' ? text.includes(pattern) : new RegExp(pattern.source, pattern.flags).test(text))
}

/** The line shown in the failure message, or null when the problem does not fail the step under these options. */
export function judge(problem: Problem, pageUrl: string, checks: ChecksOption, allow: Array<string | RegExp>): string | null {
  if (checks === false) return null
  const options = typeof checks === 'object' ? checks : {}
  const text = problem.kind === 'console' ? problem.text : problem.kind === 'exception' ? problem.message : problem.url
  if (matchesAllow(text, allow)) return null

  if (problem.kind === 'console' || problem.kind === 'exception') {
    // Chromium's own network diagnostics are judged by the network rules, through the request they describe.
    if (problem.kind === 'console' && (problem.text.startsWith('Failed to load resource:') || problem.text.includes('has been blocked by CORS policy'))) return null
    if (problem.source && hasOrigin(problem.source) && !sameOrigin(problem.source, pageUrl) && !options.thirdParty) return null
    return problem.kind === 'console' ? `console error: ${problem.text}` : `exception: ${problem.message}`
  }

  const own = problem.navigation || sameOrigin(problem.url, pageUrl)
  if (!own && !options.thirdParty) return null
  if (problem.kind === 'requestfailed') {
    // Chromium aborts in-flight requests when the page navigates away; that is not a bug in the page.
    if (problem.failure === 'net::ERR_ABORTED') return null
    if (problem.image) return `broken image: ${problem.url} (${problem.failure})`
    return problem.navigation || options.thirdParty ? `failed request: ${problem.method} ${problem.url} (${problem.failure})` : null
  }
  if (problem.status < 400) return null
  if (problem.image) return `broken image: ${problem.url} (${problem.status})`
  return problem.status >= 500 || options.status4xx ? `${problem.status} ${problem.method} ${problem.url}` : null
}
