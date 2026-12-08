/**
 * Line diff between expected and actual renderings. `-` lines are expected, `+` lines are actual.
 * Unchanged runs longer than 2 × context lines are collapsed.
 */
export function diffLines(expected: string, actual: string, context = 3): string {
  const a = expected.split('\n')
  const b = actual.split('\n')
  // ponytail: O(n·m) LCS table; fine for rendered values (capped by pretty()), Myers if diffs get huge
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)

  const ops: Array<[' ' | '-' | '+', string]> = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) ops.push([' ', a[i++]!]), j++
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) ops.push(['-', a[i++]!])
    else ops.push(['+', b[j++]!])
  }
  while (i < a.length) ops.push(['-', a[i++]!])
  while (j < b.length) ops.push(['+', b[j++]!])

  const keep = ops.map(([op], k) => op !== ' ' || ops.slice(Math.max(0, k - context), k + context + 1).some(([o]) => o !== ' '))
  // Collapsing a single line into "…" hides it without saving space.
  for (let k = 0; k < keep.length; k++) if (!keep[k] && keep[k - 1] !== false && keep[k + 1] !== false) keep[k] = true
  const out: string[] = []
  ops.forEach(([op, line], k) => {
    if (keep[k]) out.push(`${op} ${line}`)
    else if (keep[k - 1] !== false) out.push('  …')
  })
  return out.join('\n')
}
