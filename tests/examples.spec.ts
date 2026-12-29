/**
 * Finding the example markings a reader is shown. Whether each one is valid is
 * the runtime's answer (`npm run test:behavior`); these cases prove what is asked.
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { openings, readExamples } from '../scripts/lib/examples.mjs'

const labels = { data: { concepts: [{ views: { default: 'BOX:RED' } }, { views: 'BOX:BLUE' }] } }
const vectors = {
  data: { concepts: [{ views: 'A:1' }, { views: 'B:2' }] },
  render: { formats: [{ id: 'default', prefix: 'VEC:1/' }] },
}

describe('example markings', () => {
  let root: string
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'examples-'))
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const write = (file: string, text: string) => {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  const read = () =>
    readExamples(
      root,
      new Map([
        ['labels@1.0.0', { document: labels }],
        ['vectors@1.0.0', { document: vectors }],
      ]),
    )

  it("takes a scheme's opening from its format prefix or the label its values share", () => {
    expect(openings(vectors)).toEqual(['VEC:1/'])
    expect(openings(labels)).toEqual(['BOX:'])
  })

  it('finds nothing to look for when the values share no label', () => {
    expect(openings({ data: { concepts: [{ views: 'LOW' }, { views: 'LOWER' }] } })).toEqual([])
  })

  it('reads whole markings from pages and definitions, without the punctuation after them', () => {
    write('README.md', 'Intro.\nMark it `box:red`, or VEC:1/A:1/B:2.\n')
    write('scheme-folder/schemes/x@1.0.0.yaml', "guidance: 'Use BOX:BLUE.'\n")
    expect(read()).toEqual([
      { scheme: 'labels@1.0.0', marking: 'box:red', file: 'README.md', line: 2 },
      { scheme: 'vectors@1.0.0', marking: 'VEC:1/A:1/B:2', file: 'README.md', line: 2 },
      {
        scheme: 'labels@1.0.0',
        marking: 'BOX:BLUE',
        file: path.join('scheme-folder', 'schemes', 'x@1.0.0.yaml'),
        line: 1,
      },
    ])
  })

  it('leaves out fragments, repeats and the markings test suites carry', () => {
    write('README.md', 'A fragment `A:1`, then BOX:RED and BOX:RED again.\n')
    write('scheme-folder/test-suites/x@1.0.0.yaml', 'marking: BOX:NONE\n')
    expect(read().map((example) => example.marking)).toEqual(['BOX:RED'])
  })
})
