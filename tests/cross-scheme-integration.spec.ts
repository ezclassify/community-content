/** Check every published scheme against the same document and reference rules. */
import * as fs from 'fs'
import * as path from 'path'
import { SchemeDocument, itSatisfiesTheSchemeContract } from './helpers/scheme-document'

const schemesDir = path.resolve(__dirname, '../scheme-folder/schemes')

/**
 * Every definition in the scheme folder's `schemes/` directory. Files are named
 * `<id>@<version>.yaml` per the scheme-folder convention.
 *
 * @param root - The directory to read.
 */
function discoverSchemes(root: string): Array<{ id: string; version: string; file: string }> {
  return fs
    .readdirSync(root)
    .map((name) => ({ name, match: /^(.+)@(.+)\.ya?ml$/.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .map((entry) => ({
      id: entry.match[1],
      version: entry.match[2],
      file: path.join(root, entry.name),
    }))
}

const discovered = discoverSchemes(schemesDir)

const publishedSchemes = [
  'access-control@1.0.0',
  'acme-handling@1.0.0',
  'cedar-valley-handling@1.0.0',
  'cedar-valley-protection@1.0.0',
  'cedar-valley@1.0.0',
  'corporate-tiers@1.0.0',
  'cvss-v4@4.0.0',
  'cvss@3.1.0',
  'demo-scheme@1.0.0',
  'llm-classify-demo-scheme@1.0.0',
  'pet-adoption@1.0.0',
  'tlp@2.0.0',
]

describe('cross-scheme document conformance', () => {
  it('discovers exactly the published schemes', () => {
    // Set equality, not containment: adding or removing a file under
    // scheme-folder/schemes/ has to be reflected here in the same commit.
    expect(discovered.map((entry) => `${entry.id}@${entry.version}`).sort()).toEqual(
      [...publishedSchemes].sort(),
    )
  })

  describe.each(discovered)('scheme: $id', ({ id, file }) => {
    const document = new SchemeDocument(file)

    itSatisfiesTheSchemeContract(document)

    it('declares the id its filename claims', () => {
      expect(document.scheme.id).toBe(id)
    })

    it('declares at least one category, one concept, and one render format', () => {
      expect(document.scheme.data.categories.length).toBeGreaterThanOrEqual(1)
      expect(document.concepts.length).toBeGreaterThanOrEqual(1)
      expect((document.scheme.render?.formats ?? []).length).toBeGreaterThanOrEqual(1)
    })

    it('names defaults among its declared formats or surface views', () => {
      const formats = (document.scheme.render?.formats ?? []).map((format) => format.id)
      const surfaces = document.scheme.render?.surfaces
      if (!surfaces) {
        expect(formats).toContain(document.scheme.render?.default)
        return
      }
      expect(document.scheme.render?.default).toBeUndefined()
      for (const surface of surfaces) {
        const defaults =
          typeof surface.default === 'string'
            ? [surface.default]
            : [surface.default.whole, surface.default.part ?? surface.default.whole]
        for (const id of defaults) expect(surface.views.map((view) => view.id)).toContain(id)
        for (const view of surface.views) expect(formats).toContain(view.format)
      }
    })

    it('gives every concept a unique id', () => {
      const ids = document.concepts.map((concept) => concept.id)
      expect(ids).toEqual([...new Set(ids)])
    })

    it('gives rules and requirements distinct ids', () => {
      const { requirements = [], rules = [] } = document.scheme
      const ids = [...requirements, ...rules].map((entry) => entry.id)
      expect(ids).toEqual([...new Set(ids)])
    })

    it('requires only categories that have concepts', () => {
      for (const requirement of document.scheme.requirements ?? []) {
        for (const category of requirement.all_of ?? requirement.any_of ?? []) {
          expect(document.categoryIds).toContain(category)
          expect(document.conceptsIn(category).length).toBeGreaterThan(0)
        }
      }
    })

    it('targets only concepts it declares from every rule', () => {
      const declared = new Set(document.concepts.map((concept) => concept.id))
      const broken = (document.scheme.rules ?? []).flatMap((rule) =>
        (typeof rule.target === 'string' ? [rule.target] : (rule.target ?? []))
          .filter((target) => !declared.has(target))
          .map((target) => `${rule.id} -> ${target}`),
      )
      expect(broken).toEqual([])
    })
  })
})
