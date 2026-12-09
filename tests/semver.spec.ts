/**
 * Contract tests for `scripts/lib/semver.mjs`: the Semantic Versioning 2.0.0
 * precedence rules the dependency age gate uses to decide that a version is at
 * or past a fix.
 */
import { compareSemver, parseSemver } from '../scripts/lib/semver.mjs'

const order = (a: string, b: string): number => compareSemver(parseSemver(a)!, parseSemver(b)!)

describe('semver parsing', () => {
  it('accepts valid versions and rejects the rest', () => {
    for (const valid of [
      '0.0.0',
      '1.0.157',
      '1.0.0-alpha.1',
      '1.0.0-0.3.7',
      '1.0.0+build.5',
      '1.0.0-x-y.z+m',
    ]) {
      expect(parseSemver(valid), valid).not.toBeNull()
    }
    for (const invalid of [
      '1',
      '1.0',
      '01.0.0',
      '1.0.0-',
      '1.0.0-01',
      'v1.0.0',
      '1.0.0.0',
      '1.0.0+',
      '',
      ' 1.0.0',
      '1.0.x',
    ]) {
      expect(parseSemver(invalid), invalid).toBeNull()
    }
    expect(parseSemver(undefined)).toBeNull()
  })
})

describe('semver precedence', () => {
  it('orders the core numerically, not as text', () => {
    expect(order('1.0.9', '1.0.10')).toBe(-1)
    expect(order('1.10.0', '1.9.9')).toBe(1)
    expect(order('2.0.0', '1.99.99')).toBe(1)
    expect(order('1.0.157', '1.0.157')).toBe(0)
  })

  it('orders the specification prerelease example chain', () => {
    const chain = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
    ]
    for (let index = 1; index < chain.length; index += 1) {
      expect(order(chain[index - 1], chain[index])).toBe(-1)
      expect(order(chain[index], chain[index - 1])).toBe(1)
    }
  })

  it('ranks a prerelease below its release and ignores build metadata', () => {
    expect(order('1.0.157-rc.1', '1.0.157')).toBe(-1)
    expect(order('1.0.156', '1.0.157-rc.1')).toBe(-1)
    expect(order('1.0.0+a', '1.0.0+b')).toBe(0)
  })
})
