/**
 * The mirror publish workflow resolves dependencies through `deps:relock`, the
 * one script that applies the seven-day cutoff, security fix selection and the
 * dependency age gate. An inline resolve in the workflow would skip all three.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const workflow = readFileSync(resolve(root, '.github/workflows/publish-mirror.yml'), 'utf8')
const scripts = (
  JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>
  }
).scripts

describe('mirror publish dependency resolve', () => {
  it('resolves through deps:relock and never with an inline package-lock-only resolve', () => {
    expect(workflow).toContain('npm run deps:relock')
    expect(workflow).not.toContain('--package-lock-only')
    expect(workflow).not.toContain('relock.mjs')
  })

  it('installs the checked lockfile with a frozen install after the relock', () => {
    const run = workflow.slice(workflow.indexOf('npm run deps:relock'))
    expect(run.indexOf('npm ci')).toBeGreaterThan(0)
    expect(run).not.toMatch(/npm install(?! --package-lock-only)/)
    expect(readFileSync(resolve(root, '.npmrc'), 'utf8')).toContain('ignore-scripts=true')
  })

  it('has deps:relock apply the cutoff, the fix selection and the age gate against the cutoff base', () => {
    const relock = scripts['deps:relock']
    const base = '--base-lockfile=node_modules/.cutoff-package-lock.json'
    expect(relock).toContain('--before=')
    expect(relock).toContain(`node scripts/select-security-fixes.mjs ${base}`)
    expect(relock).toContain(`npm run check:dependency-age -- ${base}`)
  })
})
