import { intent, expect } from 'intended'
import { codeOnly, elideTypeImports } from '../src/resolve.ts'

intent('the usage scan blanks strings, comments and regular expressions, and keeps template code', () => {
  const cases: [string, string][] = [
    ['const a = "Shape" + b', 'const a = "     " + b'],
    ['f(`x ${Shape} y ${ {a: 1}.a } z`)', 'f(`  ${Shape}   ${ {a: 1}.a }  `)'],
    ['// Shape\nx', '        \nx'],
    ['/* Shape */x', '           x'],
    ['a = /Sh[/]ape/g.test(s)', 'a = /        /g.test(s)'],
    ['a = b / Shape / 2', 'a = b / Shape / 2'],
    ['return /x/', 'return / /'],
    ["'it\\'s' + Shape", "'     ' + Shape"],
    ['`a${`b${Shape}`}`', '` ${` ${Shape}`}`'],
  ]
  for (const [input, want] of cases) expect(codeOnly(input)).toBe(want)
})

intent('imports used only as types get `type`; values, property keys and side-effect imports stay', () => {
  const source = [
    "import { Shape, unit, Named as N, type Old } from './shapes'",
    "import { Id } from './ids'",
    "import Def, { Only } from './def'",
    "import { Key } from './keys'",
    "import './side-effect'",
    "export const area = (s: Shape, n?: N, o?: Old, id?: Id, d?: Only): number => s.size * unit * Def",
    "export const error = `Shape error: ${unit}` // Id",
    "export const keys = { Key: 1 }",
  ].join('\n')
  expect(elideTypeImports(source).split('\n').slice(0, 5)).toEqual([
    "import { type Shape, unit, type Named as N, type Old } from './shapes'",
    "import type { Id } from './ids'",
    "import Def, { type Only } from './def'",
    "import { Key } from './keys'",
    "import './side-effect'",
  ])
})

intent('files without eligible named imports keep their text across repeated scans', () => {
  const sources = [
    "import type { Shape } from './shape'\nexport const area = (shape: Shape) => shape.size\n",
    "import helper from './helper'\nexport function run(): void { helper() }\n",
    "import * as helpers from './helpers'\nexport const result = { value: helpers.value }\n",
  ]
  for (let repeat = 0; repeat < 3; repeat++) {
    for (const source of sources) expect(elideTypeImports(source)).toBe(source)
    expect(elideTypeImports("import { Shape } from './shape'\nexport const area = (shape: Shape) => shape.size")).toContain('import type { Shape }')
  }
})
