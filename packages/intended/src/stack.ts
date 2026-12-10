import { relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRAMEWORK_DIR = fileURLToPath(new URL('.', import.meta.url))
const internalDirs = [FRAMEWORK_DIR]

/** Lets companion packages (for example @intendedjs/playwright) hide their own frames from user-facing locations. */
export function registerInternalDir(url: string | URL): void {
  internalDirs.push(fileURLToPath(new URL('.', url)))
}

interface Frame {
  file: string
  line: number
  column: number
}

const FRAME = /(?:at |\()((?:file:\/\/)?(?:\/|[A-Za-z]:\\)[^()]+?):(\d+):(\d+)\)?$/

export function parseFrames(stack: string | undefined): Frame[] {
  const frames: Frame[] = []
  for (const line of (stack ?? '').split('\n')) {
    if (!line.trimStart().startsWith('at ')) continue
    const m = FRAME.exec(line)
    if (!m) continue
    const file = m[1]!.startsWith('file://') ? fileURLToPath(m[1]!) : m[1]!
    frames.push({ file, line: Number(m[2]), column: Number(m[3]) })
  }
  return frames
}

export const isUserFrame = (f: Frame) =>
  !f.file.includes(`${sep}node_modules${sep}`) && !internalDirs.some((d) => f.file.startsWith(d))

/** `file` relative to `root`, with `/` separators on every platform. */
export const posixRelative = (root: string, file: string) => relative(root, file).split(sep).join('/')

/** First frame in user code, as `file:line:col` relative to `root`. */
export function userLocation(stack: string | undefined, root: string): string | undefined {
  const frame = parseFrames(stack).find(isUserFrame)
  return frame && `${posixRelative(root, frame.file)}:${frame.line}:${frame.column}`
}

/** Removes framework, node_modules and node: internal frames, and makes paths relative. */
export function cleanStack(stack: string | undefined, root: string): string | undefined {
  if (!stack) return stack
  const lines = stack.split('\n')
  const kept = lines.filter((line) => {
    if (!line.trimStart().startsWith('at ')) return true
    if (line.includes('node:') && !line.includes('file://')) return false
    const [frame] = parseFrames(line)
    return frame ? isUserFrame(frame) : false
  })
  const prefix = root.endsWith(sep) ? root : root + sep
  // A mockImport generation tags its module URLs; the file is the same.
  return kept.join('\n').replaceAll(`file://${prefix}`, '').replaceAll(prefix, '').replace(/\?intended-gen=\d+/g, '')
}
