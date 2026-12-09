// What the extension gives Intended Pro's features (bundled from the private intended-pro repository in the published
// extension). A narrow, stable surface: Pro code builds on this, not on the extension's internals.
/// <reference types="vscode" />
import type * as vscode from 'vscode'
import type { RunEvent } from 'intended'
import type { ExplorerProject } from './explorer.ts'
import type { Pro } from './pro.ts'

export interface ProHost {
  context: vscode.ExtensionContext
  /** The license, and the gate every Pro feature calls before it acts. */
  pro: Pro
  /** Writes to the Intended output channel. */
  log(message: string): void
  /** The workspace folders with Intended, with their intents and latest results. */
  projects(): ExplorerProject[]
  /** The Node.js that runs intents (`intended.nodePath`, else found on PATH or through the login shell). */
  node(): Promise<string>
  /** Every event of every run, continuous runs included, as it arrives. */
  onDidRunEvent: vscode.Event<{ project: ExplorerProject; event: RunEvent }>
}
