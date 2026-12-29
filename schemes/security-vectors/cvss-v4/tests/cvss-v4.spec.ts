/** Check the CVSS v4.0 metric vocabulary, requirements and formats in the authored YAML. */
import {
  schemeDocument,
  itSatisfiesTheSchemeContract,
  view,
} from '../../../../tests/helpers/scheme-document'

const cvssV4 = schemeDocument('schemes/cvss-v4@4.0.0.yaml')

/** The formats that emit a vector string, as opposed to a single rating. */
function vectorFormats(): Array<Record<string, unknown>> {
  return (cvssV4.scheme.render?.formats ?? []).filter((format) => format.id !== 'severity')
}

/** Does any concept in this category carry the given `metric` view? */
function categoryHasMetricValue(categoryId: string, metric: string): boolean {
  return cvssV4.conceptsIn(categoryId).some((concept) => view(concept, 'metric') === metric)
}

describe('CVSS v4.0 scheme document', () => {
  itSatisfiesTheSchemeContract(cvssV4)

  it('is the CVSS v4.0 scheme', () => {
    expect(cvssV4.scheme.id).toBe('cvss-v4')
    expect(cvssV4.scheme.version).toBe('4.0.0')
    expect(cvssV4.scheme.name).toBe('CVSS v4.0')
  })

  const baseMetrics = [
    'attack_vector',
    'attack_complexity',
    'attack_requirements',
    'privileges_required',
    'user_interaction',
    'vc_impact',
    'vi_impact',
    'va_impact',
    'sc_impact',
    'si_impact',
    'sa_impact',
  ]

  it('declares the Base metric categories', () => {
    expect(cvssV4.categoryIds).toEqual(expect.arrayContaining(baseMetrics))
  })

  it('requires every Base metric and no other', () => {
    expect(cvssV4.scheme.requirements).toEqual([
      { id: 'base-metrics-required', all_of: baseMetrics },
    ])
  })

  // A rating belongs on the report. A bare word such as Critical would break a vector.
  it('keeps the qualitative severity rating out of the vector-shaped formats', () => {
    const vectors = vectorFormats()
    // Require actual vector formats and fields so the severity assertion
    // cannot pass vacuously on an empty projection.
    expect(vectors.length).toBeGreaterThan(0)
    for (const format of vectors) {
      const written = ((format.fields ?? []) as Array<{ category?: string }>).map(
        (field) => field.category,
      )
      expect(written.length, `${format.id} writes no field`).toBeGreaterThan(0)
      expect({ format: format.id, carriesSeverity: false }).toEqual({
        format: format.id,
        carriesSeverity: written.includes('severity'),
      })
    }
  })

  it('renders the qualitative severity rating through a format of its own', () => {
    const severity = (cvssV4.scheme.render?.formats ?? []).find(
      (format) => format.id === 'severity',
    )
    expect(severity).toBeDefined()
    // The ordered fields declare the categories this format writes.
    expect(
      ((severity?.fields ?? []) as Array<{ category?: string }>).map((field) => field.category),
    ).toEqual(['severity'])
    expect(severity?.view).toBe('default')
  })

  it('judges a qualitative rating independently from a complete vector', () => {
    expect(cvssV4.category('severity')?.scopes).toEqual(['severity'])
    for (const category of cvssV4.scheme.data.categories) {
      if (category.id === 'severity') continue
      expect(category.scopes).toBeUndefined()
    }
    expect(cvssV4.scheme.render?.formats?.find((format) => format.id === 'severity')?.surface).toBe(
      'severity',
    )
  })

  it('declares the Threat and Supplemental categories', () => {
    expect(cvssV4.categoryIds).toEqual(
      expect.arrayContaining([
        'exploit_maturity',
        'safety',
        'automatable',
        'recovery',
        'value_density',
        'response_effort',
        'provider_urgency',
      ]),
    )
  })

  // AU:N means at least one of the four steps resists automation. Other steps may be automated.
  it('states the Automatable pair without inverting the quantifier', () => {
    const automatable = cvssV4.conceptsIn('automatable').map((concept) => ({
      id: concept.id,
      definition: concept.definition,
    }))
    expect(automatable).toEqual([
      {
        id: 'AU_X',
        definition:
          'This Supplemental metric has not been evaluated and does not affect the CVSS score.',
      },
      {
        id: 'AU_N',
        definition:
          'The attacker cannot reliably automate every stage of the kill chain, from reconnaissance through exploitation, for this vulnerability.',
      },
      {
        id: 'AU_Y',
        definition:
          'Every stage of the kill chain, from reconnaissance through exploitation, can be automated reliably for this vulnerability.',
      },
    ])
  })

  it('declares the Environmental group: Security Requirements and Modified Base metrics', () => {
    expect(cvssV4.categoryIds).toEqual(
      expect.arrayContaining([
        // Security Requirements
        'confidentiality_requirement',
        'integrity_requirement',
        'availability_requirement',
        // Modified Base metrics
        'modified_attack_vector',
        'modified_attack_complexity',
        'modified_attack_requirements',
        'modified_privileges_required',
        'modified_user_interaction',
        'modified_vc_impact',
        'modified_vi_impact',
        'modified_va_impact',
        'modified_sc_impact',
        'modified_si_impact',
        'modified_sa_impact',
      ]),
    )
  })

  // FIRST allows Safety only on Modified Subsequent Integrity and Availability.
  // MSC:S is not a value in the specification, and authoring it would let a
  // scorer record a safety impact on confidentiality, which means nothing.
  it('exposes the Safety (S) special value only on MSI and MSA, never MSC', () => {
    expect(categoryHasMetricValue('modified_si_impact', 'S')).toBe(true)
    expect(categoryHasMetricValue('modified_sa_impact', 'S')).toBe(true)
    expect(categoryHasMetricValue('modified_sc_impact', 'S')).toBe(false)
  })

  // Counts are exact so a dropped or duplicated metric fails here rather than
  // slipping through a loose bound.
  it('declares 33 metric categories and 120 metric values', () => {
    expect(cvssV4.scheme.data.categories).toHaveLength(33)
    expect(cvssV4.concepts).toHaveLength(120)
  })

  it('declares the five qualitative severity ratings', () => {
    expect(cvssV4.conceptsIn('severity').map((concept) => concept.id)).toEqual([
      'SEV_CRITICAL',
      'SEV_HIGH',
      'SEV_MEDIUM',
      'SEV_LOW',
      'SEV_NONE',
    ])
  })

  // A rating is written as a bare word on its own line. A metric spelled the same
  // way would make that line ambiguous.
  it('spells no metric value the way a severity rating is written', () => {
    const spellings = (concept: (typeof cvssV4.concepts)[number]): string[] =>
      [
        ...[concept.views ?? {}].flatMap((views) =>
          typeof views === 'string' ? [views] : Object.values(views),
        ),
        ...(concept.aliases ?? []),
      ].map((text) => text.toLowerCase())
    const ratings = new Set(cvssV4.conceptsIn('severity').flatMap(spellings))
    expect(ratings.size).toBeGreaterThan(0)
    const clashes = cvssV4.concepts
      .filter((concept) => !concept.categories?.includes('severity'))
      .filter((concept) => spellings(concept).some((text) => ratings.has(text)))
      .map((concept) => concept.id)
    expect(clashes).toEqual([])
  })

  it('records a case correction for lowercase metric values', () => {
    const fixCase = cvssV4.scheme.parse?.normalize?.find((rule) => rule.id === 'fix-case')
    expect(fixCase).toBeDefined()
    const pattern = new RegExp(String(fixCase?.pattern))
    expect(pattern.test('av:n')).toBe(true)
    expect(pattern.test('msi:s')).toBe(true)
  })

  it('declares every metric category as single-pick', () => {
    const repeatable = cvssV4.scheme.data.categories
      .filter((category) => category.single !== true)
      .map((category) => category.id)
    expect(repeatable).toEqual([])
  })
})
