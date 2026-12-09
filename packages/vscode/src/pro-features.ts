// Intended Pro's features. Builds from this repository have none: the published extension bundles the private
// intended-pro package in place of this file, with the same export.
import type { ProHost } from './pro-host.ts'

/** Starts the Pro features; what it returns is exposed to the extension's tests as `Api.proFeatures`. */
export function activateProFeatures(_host: ProHost): unknown {
  return undefined
}
