export interface Semver {
  core: [bigint, bigint, bigint]
  prerelease: string[] | null
}
export function parseSemver(text: unknown): Semver | null
export function compareSemver(a: Semver, b: Semver): -1 | 0 | 1
