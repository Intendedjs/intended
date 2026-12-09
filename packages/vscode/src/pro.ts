// Intended Pro in the editor: the license key in VS Code's secret storage, the commands to enter, check and remove it,
// the `intended.pro` context key for menus, and `require`, the gate every Pro feature calls first.
/// <reference types="vscode" />
import * as vscode from 'vscode'
import { checkLicense, type License, type LicenseCheck } from './license.ts'
import { LICENSE_PUBLIC_KEY } from './license-key.ts'

export const PRO_URL = 'https://intendedjs.com/pro/'
const SECRET = 'intended.license'

export interface Pro {
  /** The active license, when there is one and it is current. */
  readonly license: License | undefined
  /** Settles once the stored key was checked. */
  readonly ready: Promise<void>
  readonly onDidChange: vscode.Event<License | undefined>
  /** True with a current license; otherwise offers Intended Pro for `feature` ("Run history") and returns false. */
  require(feature: string): Promise<boolean>
}

export function registerPro(context: vscode.ExtensionContext, log: (m: string) => void): Pro {
  const changed = new vscode.EventEmitter<License | undefined>()
  let license: License | undefined
  /** Why the stored key does not unlock Pro (expired, for one), for the status command. */
  let problem: Extract<LicenseCheck, { ok: false }> | undefined

  const apply = (check: LicenseCheck | undefined) => {
    license = check?.ok ? check.license : undefined
    problem = check?.ok === false ? check : undefined
    void vscode.commands.executeCommand('setContext', 'intended.pro', !!license)
    changed.fire(license)
  }

  const ready = (async () => {
    const key = await context.secrets.get(SECRET)
    const check = key ? checkLicense(key, LICENSE_PUBLIC_KEY) : undefined
    if (check && !check.ok) log(`license: ${check.reason}`)
    apply(check)
  })()

  const describe = (l: License) => `licensed to ${l.name}${l.seats > 1 ? ` (${l.seats} seats)` : ''}${l.expires ? ` until ${l.expires}` : ''}`

  async function enter(given?: string) {
    const key =
      given ??
      (await vscode.window.showInputBox({
        title: 'Intended Pro',
        prompt: 'Paste your license key',
        placeHolder: 'IPRO1-…',
        ignoreFocusOut: true,
        validateInput: (v) => {
          const check = v.trim() ? checkLicense(v, LICENSE_PUBLIC_KEY) : undefined
          return check && !check.ok ? check.reason : undefined
        },
      }))
    if (!key?.trim()) return
    const check = checkLicense(key, LICENSE_PUBLIC_KEY)
    if (!check.ok) return void vscode.window.showErrorMessage(`Intended: ${check.reason}`)
    await context.secrets.store(SECRET, key.replace(/\s+/g, ''))
    apply(check)
    log(`license: ${check.license.id}, ${describe(check.license)}`)
    void vscode.window.showInformationMessage(`Intended Pro is on, ${describe(check.license)}. Thank you!`)
  }

  const buy = () => vscode.env.openExternal(vscode.Uri.parse(PRO_URL))

  context.subscriptions.push(
    changed,
    vscode.commands.registerCommand('intended.pro.enterLicense', (key?: string) => enter(typeof key === 'string' ? key : undefined)),
    vscode.commands.registerCommand('intended.pro.removeLicense', async () => {
      await context.secrets.delete(SECRET)
      apply(undefined)
      void vscode.window.showInformationMessage('Intended: the license key was removed from this machine.')
    }),
    vscode.commands.registerCommand('intended.pro.buy', buy),
    vscode.commands.registerCommand('intended.pro.status', async () => {
      if (license) return void vscode.window.showInformationMessage(`Intended Pro, ${describe(license)}.`)
      const pick = await vscode.window.showInformationMessage(
        problem ? `Intended: ${problem.reason}` : 'Intended Pro adds run history and flakiness, a trace viewer and AI help to the free extension.',
        'Get Intended Pro',
        'Enter License Key',
      )
      if (pick === 'Get Intended Pro') void buy()
      else if (pick === 'Enter License Key') void enter()
    }),
    // Settings Sync and other machines: a key stored elsewhere arrives through the secret store.
    context.secrets.onDidChange(async (e) => {
      if (e.key !== SECRET) return
      const key = await context.secrets.get(SECRET)
      apply(key ? checkLicense(key, LICENSE_PUBLIC_KEY) : undefined)
    }),
  )

  return {
    get license() {
      return license
    },
    ready,
    onDidChange: changed.event,
    async require(feature) {
      await ready
      if (license) return true
      const pick = await vscode.window.showInformationMessage(
        problem ? `${feature} is part of Intended Pro. ${problem.reason}` : `${feature} is part of Intended Pro.`,
        'Get Intended Pro',
        'Enter License Key',
      )
      if (pick === 'Get Intended Pro') void buy()
      else if (pick === 'Enter License Key') await enter()
      return !!license
    },
  }
}
