import { statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** TypeScript fallbacks, in resolution order, after Node's normal resolution fails. */
export function extensionCandidates(base: string): string[] {
  return [
    ...(base.endsWith('.js') ? [base.slice(0, -3) + '.ts'] : []),
    ...(base.endsWith('.mjs') ? [base.slice(0, -4) + '.mts'] : []),
    `${base}.ts`,
    `${base}.mts`,
    `${base}/index.ts`,
  ]
}

export const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

export function registerExtensionResolution(enabled: boolean) {
  // With resolution off, observe failures only so the hint retains the exact (possibly transitive) specifier.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (!(err instanceof Error)) throw err
        const code = (err as NodeJS.ErrnoException).code
        if (!['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(code ?? '') || !context.parentURL?.startsWith('file:') || !/^(\.\.?\/|\/|file:)/.test(specifier)) throw err
        const url = new URL(specifier, context.parentURL)
        const hit = extensionCandidates(fileURLToPath(url)).find(isFile)
        if (hit) {
          if (enabled) {
            const candidate = pathToFileURL(hit)
            candidate.search = url.search
            candidate.hash = url.hash
            return nextResolve(candidate.href, context)
          }
          if (code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier)) {
            err.message += `\nSet resolveExtensions: true in intended.config.ts to import '${specifier}' without its extension.`
          }
        }
        throw err
      }
    },
  })
}
