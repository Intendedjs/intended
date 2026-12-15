export type ChecksOption = boolean | { status4xx?: boolean; thirdParty?: boolean }

export type Problem =
  | { kind: 'console'; text: string; source?: string }
  | { kind: 'exception'; message: string; source?: string }
  | { kind: 'response'; method: string; url: string; status: number; image: boolean; navigation: boolean }
  | { kind: 'requestfailed'; method: string; url: string; failure: string; image: boolean; navigation: boolean }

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
    if (problem.kind === 'console' && problem.text.startsWith('Failed to load resource:')) return null
    if (problem.source && !sameOrigin(problem.source, pageUrl) && !options.thirdParty) return null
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
