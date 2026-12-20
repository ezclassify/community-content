/** Read authored YAML and validate it against the published scheme schema. */
import * as path from 'path'
import type { CategoryRequirementDoc, ParseConfigDoc } from '@ezclassify/types'
import { parseDocument, validateFile } from '@ezclassify/validator'

/** A category as authored under `scheme.data.categories`. */
export interface AuthoredCategory {
  id: string
  label?: string
  single?: boolean
  scopes?: string[]
  rollup?: string
  position?: number
}

/**
 * A concept as authored under `scheme.data.concepts`.
 *
 * `views` is authored either as a map keyed by view name or as a plain string.
 * The string form is a schema-sanctioned shorthand for `{ default: "..." }`
 * and several schemes here use it; read it through {@link defaultView} rather
 * than reaching for `views.default` directly.
 */
export interface AuthoredConcept {
  id: string
  name?: string
  definition?: string
  /** Where in the governing document this concept was read from. Provenance only. */
  citation?: string
  categories?: string[]
  parents?: string[]
  rank?: number
  position?: number
  views?: string | Record<string, string>
  color?: { background: string; text: string }
}

/**
 * The `default` view of a concept, expanding the plain-string shorthand the
 * same way the engine loader does.
 *
 * @param concept - The authored concept.
 * @returns The default view text, or `undefined` when none is declared.
 */
export function defaultView(concept: AuthoredConcept): string | undefined {
  if (typeof concept.views === 'string') return concept.views
  return concept.views?.default
}

/**
 * A string declares only the default view.
 *
 * @param concept - The authored concept.
 * @param view - The view name to read.
 */
export function view(concept: AuthoredConcept, view: string): string | undefined {
  if (typeof concept.views === 'string') return view === 'default' ? concept.views : undefined
  return concept.views?.[view]
}

/** A rule as authored under `scheme.rules`. */
export interface AuthoredRule {
  id: string
  action: string
  message?: string
  target?: string | string[]
}

/** The body inside the top-level `scheme:` envelope, as authored. */
export interface AuthoredScheme {
  id: string
  version: string
  name: string
  requirements?: CategoryRequirementDoc[]
  parse?: ParseConfigDoc
  data: {
    categories: AuthoredCategory[]
    concepts: AuthoredConcept[]
  }
  rules?: AuthoredRule[]
  render?: {
    color_from?: string
    formats?: Array<Record<string, unknown>>
    default?: string
    surfaces?: Array<{
      surface: string
      default: string | { whole: string; part?: string }
      views: Array<{ id: string; format: string }>
    }>
  }
}

/**
 * One scheme document, read once and queried by the spec that owns it.
 */
export class SchemeDocument {
  readonly file: string
  readonly scheme: AuthoredScheme

  constructor(file: string) {
    this.file = file
    this.scheme = (parseDocument(file) as { scheme: AuthoredScheme }).scheme
  }

  /** Ids of every declared category, in authored order. */
  get categoryIds(): string[] {
    return this.scheme.data.categories.map((category) => category.id)
  }

  /** Every concept the scheme writes by hand, in authored order. */
  get concepts(): AuthoredConcept[] {
    return this.scheme.data.concepts
  }

  /** One category by id, or `undefined` when it is not declared. */
  category(id: string): AuthoredCategory | undefined {
    return this.scheme.data.categories.find((category) => category.id === id)
  }

  /** Concepts declared as members of one category, in authored order. */
  conceptsIn(categoryId: string): AuthoredConcept[] {
    return this.concepts.filter((concept) => (concept.categories ?? []).includes(categoryId))
  }

  /** The default view of every concept in one category, in authored order. */
  defaultViewsIn(categoryId: string): (string | undefined)[] {
    return this.conceptsIn(categoryId).map(defaultView)
  }

  /** One rule by id, or `undefined` when it is not declared. */
  rule(id: string): AuthoredRule | undefined {
    return (this.scheme.rules ?? []).find((rule) => rule.id === id)
  }
}

/**
 * Read a scheme document from the repository's `scheme-folder/`.
 *
 * @param relativePath - Path under `scheme-folder/`, for example
 *   `schemes/tlp@2.0.0.yaml`.
 */
export function schemeDocument(relativePath: string): SchemeDocument {
  return new SchemeDocument(path.resolve(__dirname, '../../scheme-folder', relativePath))
}

/**
 * Register the shared schema, identity and reference checks for a scheme.
 *
 * @param document - The document under test.
 */
export function itSatisfiesTheSchemeContract(document: SchemeDocument): void {
  it('validates against the published scheme schema', () => {
    const result = validateFile(document.file, 'scheme')
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('declares the identity its filename claims', () => {
    expect(path.basename(document.file)).toBe(
      `${document.scheme.id}@${document.scheme.version}.yaml`,
    )
  })

  it('gives every concept a default view and at least one category', () => {
    for (const concept of document.concepts) {
      expect(concept.id).toBeTruthy()
      expect(defaultView(concept)).toBeDefined()
      expect((concept.categories ?? []).length).toBeGreaterThan(0)
    }
  })

  it('points every concept at a category the document declares', () => {
    const declared = new Set(document.categoryIds)
    for (const concept of document.concepts) {
      for (const categoryId of concept.categories ?? []) {
        expect({ concept: concept.id, category: categoryId }).toEqual({
          concept: concept.id,
          category: declared.has(categoryId) ? categoryId : `UNDECLARED:${categoryId}`,
        })
      }
    }
  })

  it('points every concept parent at a concept the document declares', () => {
    const declared = new Set(document.concepts.map((concept) => concept.id))
    for (const concept of document.concepts) {
      for (const parentId of concept.parents ?? []) {
        expect({ concept: concept.id, parent: parentId }).toEqual({
          concept: concept.id,
          parent: declared.has(parentId) ? parentId : `UNDECLARED:${parentId}`,
        })
      }
    }
  })
}
