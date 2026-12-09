import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const IMPORT = /(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s*['"](\.{1,2}\/[^'"]+)['"]/g

/**
 * Files changed relative to `ref` (default HEAD), plus untracked files. Absolute paths.
 * Resolved from `root` through `--show-cdup`, not from `--show-toplevel`: git spells the top level its own way
 * (8.3 short names and symlinks resolved on Windows, forward slashes), which would never match the test file paths.
 */
export function gitChangedFiles(root: string, ref = 'HEAD'): string[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  const top = resolve(root, git('rev-parse', '--show-cdup').trim())
  const changed = git('diff', '--name-only', ref).split('\n')
  const untracked = git('ls-files', '--others', '--exclude-standard', '--full-name').split('\n')
  return [...changed, ...untracked].filter(Boolean).map((f) => resolve(top, f))
}

/** Relative imports of a module, resolved to absolute paths (static parse, best effort). */
function localImports(file: string): string[] {
  let source: string
  try {
    source = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out: string[] = []
  for (const m of source.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3]!
    const base = resolve(dirname(file), spec)
    // `./x.js` may be written for a `./x.ts` source.
    const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`, `${base}/index.ts`]
    const hit = candidates.find((c) => existsSync(c))
    if (hit) out.push(hit)
  }
  return out
}

/**
 * Test files affected by `changed`: the file itself changed, or it imports a changed file transitively.
 * ponytail: regex import parse, no tsconfig paths or package self-imports; a real module graph if that matters.
 */
export function affectedTestFiles(testFiles: string[], changed: Iterable<string>): string[] {
  const importedBy = new Map<string, string[]>()
  const seen = new Set<string>()
  const queue = [...testFiles]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const dep of localImports(file)) {
      const by = importedBy.get(dep)
      if (by) by.push(file)
      else importedBy.set(dep, [file])
      queue.push(dep)
    }
  }
  const hit = new Set<string>()
  const walk = [...changed]
  while (walk.length) {
    const file = walk.pop()!
    if (hit.has(file)) continue
    hit.add(file)
    walk.push(...(importedBy.get(file) ?? []))
  }
  return testFiles.filter((f) => hit.has(f))
}
