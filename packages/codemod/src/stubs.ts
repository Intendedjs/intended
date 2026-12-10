/** Plain source emitted into converted files, with state shared by that intent's hooks and body. */
export function stubHelpers(name: string, create: string, states: string, typed: boolean): string {
  const type = (text: string) => typed ? `: ${text}` : ''
  return `const ${create} = (t${type("import('intended').Tools")}) => {
  const target = globalThis
  const env = process.env
  const { defineProperty, getOwnPropertyDescriptor, hasOwn } = Object
  const remove = Reflect.deleteProperty
  const stringify = String
  const globals = new Map${typed ? '<PropertyKey, PropertyDescriptor | undefined>' : ''}()
  const envs = new Map${typed ? '<string, string | undefined>' : ''}()
  const unstubAllGlobals = () => {
    for (const [key, original] of globals) {
      if (original === undefined) remove(target, key)
      else defineProperty(target, key, original)
    }
    globals.clear()
  }
  const unstubAllEnvs = () => {
    for (const [key, original] of envs) {
      if (original === undefined) delete env[key]
      else env[key] = original
    }
    envs.clear()
  }
  t.cleanup(() => { try { unstubAllGlobals() } finally { unstubAllEnvs() } })
  return {
    stubGlobal(key${type('PropertyKey')}, value${type('unknown')}) {
      key = typeof key === 'symbol' ? key : stringify(key)
      if (!globals.has(key)) globals.set(key, getOwnPropertyDescriptor(target, key))
      defineProperty(target, key, { value, writable: true, configurable: true, enumerable: true })
    },
    stubEnv(key${type('string')}, value${type('string | boolean | undefined')}) {
      if (!envs.has(key)) envs.set(key, hasOwn(env, key) ? env[key] : undefined)
      if (value === undefined) delete env[key]
      else env[key] = ['PROD', 'DEV', 'SSR'].includes(key) ? (value ? '1' : '') : stringify(value)
    },
    unstubAllGlobals,
    unstubAllEnvs,
  }
}
const ${states} = new WeakMap${typed ? `<import('intended').Tools, ReturnType<typeof ${create}>>` : ''}()
const ${name} = (t${type("import('intended').Tools")}) => {
  let state = ${states}.get(t)
  if (!state) { state = ${create}(t); ${states}.set(t, state) }
  return state
}`
}
