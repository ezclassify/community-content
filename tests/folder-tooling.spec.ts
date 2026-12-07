/**
 * The folder commands, and the lane they feed.
 *
 * `validate`, `fmt`, and `build` are the commands CONTRIBUTING tells a
 * contributor to run, so this file proves they run on a clean clone and that
 * each one can actually fail. A validator that cannot go red is a validator
 * that proves nothing.
 *
 * Every case that runs a command copies the scheme folder into an OS temp dir,
 * so nothing here writes to the checked-in tree.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const repoRoot = path.resolve(__dirname, '..')
const folder = path.join(repoRoot, 'scheme-folder')

interface Run {
  code: number
  out: string
  err: string
}

/** Run a repository script and capture its outcome rather than throwing. */
function run(script: string, args: string[] = [], cwd = repoRoot): Run {
  try {
    const out = execFileSync('node', [script, ...args], {
      cwd,
      encoding: 'utf-8',
      stdio: 'pipe',
    })
    return { code: 0, out, err: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { code: err.status ?? 1, out: err.stdout ?? '', err: err.stderr ?? '' }
  }
}

const temps: string[] = []

afterEach(() => {
  while (temps.length > 0) fs.rmSync(temps.pop() as string, { recursive: true, force: true })
})

/**
 * Copy the whole repository's scripts plus a mutable copy of the scheme folder
 * into a temp root, so a validation run can be pointed at a broken folder
 * without touching the real one.
 */
function repoWithMutableFolder(): string {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'community-content-'))
  temps.push(dest)
  fs.cpSync(path.join(repoRoot, 'scripts'), path.join(dest, 'scripts'), { recursive: true })
  fs.cpSync(folder, path.join(dest, 'scheme-folder'), { recursive: true })
  // Symlinked, not copied: the scripts only read from it, and copying a full
  // dependency tree per case turns a fast unit test into a slow one.
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(dest, 'node_modules'), 'dir')
  fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(dest, 'package.json'))
  return dest
}

describe('npm run validate', () => {
  it('passes on the committed folder and reports the suites it checked', () => {
    const result = run('scripts/validate-folder.mjs')
    expect(result.code).toBe(0)
    expect(result.out).toContain('is valid')
    expect(result.out).toMatch(/\d+ test suites/)
  })

  it('fails when a scheme does not satisfy its published JSON Schema', () => {
    const root = repoWithMutableFolder()
    const scheme = path.join(root, 'scheme-folder', 'schemes', 'tlp@2.0.0.yaml')
    fs.writeFileSync(
      scheme,
      fs.readFileSync(scheme, 'utf-8').replace('  version: 2.0.0', '  version: []'),
    )
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('schema_invalid')
  })

  it('fails when the manifest disagrees with disk', () => {
    const root = repoWithMutableFolder()
    fs.rmSync(path.join(root, 'scheme-folder', 'schemes', 'tlp@2.0.0.yaml'))
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('manifest_extra_entry')
  })

  it('fails when a suite composes a version this folder does not hold', () => {
    const root = repoWithMutableFolder()
    const suite = path.join(root, 'scheme-folder', 'test-suites', 'tlp-tests@1.0.0.yaml')
    fs.writeFileSync(
      suite,
      fs.readFileSync(suite, 'utf-8').replace('      version: 2.0.0', '      version: 9.9.9'),
    )
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('composition.scheme names scheme "tlp@9.9.9"')
  })

  it('fails when a suite does not satisfy the published suite schema', () => {
    const root = repoWithMutableFolder()
    const suite = path.join(root, 'scheme-folder', 'test-suites', 'tlp-tests@1.0.0.yaml')
    fs.writeFileSync(
      suite,
      fs.readFileSync(suite, 'utf-8').replace('      operation: render\n', ''),
    )
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('suite_schema_invalid')
  })

  it('fails when a suite file is not named for the suite it holds', () => {
    const root = repoWithMutableFolder()
    const dir = path.join(root, 'scheme-folder', 'test-suites')
    fs.renameSync(path.join(dir, 'tlp-tests@1.0.0.yaml'), path.join(dir, 'tlp-tests@2.0.0.yaml'))
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('suite_filename_mismatch')
  })

  it('fails when a crosswalk pins a scheme version this folder does not hold', () => {
    const root = repoWithMutableFolder()
    const crosswalk = path.join(root, 'scheme-folder', 'crosswalks', 'cvss-31-to-40@1.0.0.yaml')
    fs.writeFileSync(
      crosswalk,
      fs.readFileSync(crosswalk, 'utf-8').replace('    version: 3.1.0', '    version: 3.0.0'),
    )
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('source_scheme names scheme "cvss@3.0.0"')
  })

  it('fails when a crosswalk runs in no test suite', () => {
    const root = repoWithMutableFolder()
    fs.rmSync(path.join(root, 'scheme-folder', 'test-suites', 'cvss-40-to-31-tests@1.0.0.yaml'))
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('crosswalk "cvss-40-to-31@1.0.0" has no test suite')
  })

  it('fails when a published scheme has no test suite', () => {
    const root = repoWithMutableFolder()
    fs.rmSync(path.join(root, 'scheme-folder', 'test-suites', 'tlp-tests@1.0.0.yaml'))
    const result = run('scripts/validate-folder.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('scheme "tlp@2.0.0" has no test suite')
  })
})

describe('npm run fmt', () => {
  it('leaves the committed manifest untouched, bytes and modification time', () => {
    const root = repoWithMutableFolder()
    const manifest = path.join(root, 'scheme-folder', 'scheme-folder.yaml')
    const committed = fs.readFileSync(path.join(folder, 'scheme-folder.yaml'), 'utf-8')
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(manifest, past, past)
    const before = fs.statSync(manifest).mtimeMs

    const result = run('scripts/fmt-folder.mjs', [], root)

    expect(result.code).toBe(0)
    expect(result.out).toContain('is current')
    expect(fs.readFileSync(manifest, 'utf-8')).toBe(committed)
    expect(fs.statSync(manifest).mtimeMs).toBe(before)
  })

  it('renames a misnamed definition and reindexes the manifest', () => {
    const root = repoWithMutableFolder()
    const schemes = path.join(root, 'scheme-folder', 'schemes')
    fs.renameSync(path.join(schemes, 'tlp@2.0.0.yaml'), path.join(schemes, 'misnamed.yaml'))

    expect(run('scripts/fmt-folder.mjs', [], root).code).toBe(0)

    expect(fs.existsSync(path.join(schemes, 'tlp@2.0.0.yaml'))).toBe(true)
    expect(fs.existsSync(path.join(schemes, 'misnamed.yaml'))).toBe(false)
    expect(run('scripts/validate-folder.mjs', [], root).code).toBe(0)
  })
})

describe('npm run build', () => {
  it('compiles exactly the folder suites, replacing anything stale', () => {
    const root = repoWithMutableFolder()
    const output = path.join(root, 'dist', 'test-suites')
    fs.mkdirSync(output, { recursive: true })
    fs.writeFileSync(path.join(output, 'unlisted-old-tests@1.0.0.json'), '{}')
    expect(run('scripts/bundle-test-suites.mjs', [], root).code).toBe(0)
    const index = JSON.parse(fs.readFileSync(path.join(output, 'index.json'), 'utf8')) as {
      testSuites: Array<{
        id: string
        version: string
        filename: string
        testPolicy?: { kind: string; id: string; version: string }
      }>
    }
    const authored = fs
      .readdirSync(path.join(root, 'scheme-folder', 'test-suites'))
      .map((name) => name.replace(/\.yaml$/, '.json'))
      .sort()
    expect(index.testSuites.map((suite) => suite.filename).sort()).toEqual(authored)
    expect(fs.readdirSync(output).sort()).toEqual(['index.json', ...authored].sort())
    expect(index.testSuites.find((suite) => suite.id === 'cedar-valley-access-tests')).toEqual({
      id: 'cedar-valley-access-tests',
      version: '1.0.0',
      testPolicy: { kind: 'access', id: 'cedar-valley-access', version: '1.0.0' },
      filename: 'cedar-valley-access-tests@1.0.0.json',
    })
    expect(index.testSuites.find((suite) => suite.id === 'tlp-tests')?.testPolicy).toEqual({
      kind: 'scheme',
      id: 'tlp',
      version: '2.0.0',
    })
    // A crosswalk suite qualifies its crosswalk, which no test policy names, so
    // it must not claim the scheme it starts from as that scheme's default.
    expect(index.testSuites.find((suite) => suite.id === 'cvss-40-to-31-tests')).toEqual({
      id: 'cvss-40-to-31-tests',
      version: '1.0.0',
      filename: 'cvss-40-to-31-tests@1.0.0.json',
    })
    const compiled = JSON.parse(
      fs.readFileSync(path.join(output, 'tlp-tests@1.0.0.json'), 'utf8'),
    ) as { testSuite: { id: string; cases: unknown[] } }
    expect(Object.keys(compiled)).toEqual(['testSuite'])
    expect(compiled.testSuite.cases.length).toBeGreaterThan(0)
  })

  it('lists the digest of every definition file in SHA256SUMS', () => {
    const root = repoWithMutableFolder()
    expect(run('scripts/write-sha256sums.mjs', [], root).code).toBe(0)
    const listed = fs
      .readFileSync(path.join(root, 'dist', 'SHA256SUMS'), 'utf8')
      .trimEnd()
      .split('\n')
    const dirs = ['schemes', 'guides', 'accesses', 'crosswalks', 'contexts']
    const files = dirs.flatMap((dir) =>
      fs.readdirSync(path.join(root, 'scheme-folder', dir)).map((name) => `${dir}/${name}`),
    )
    expect(listed.map((line) => line.slice(66)).sort()).toEqual(files.sort())
    expect(listed.map((line) => line.slice(66))).toEqual(
      listed.map((line) => line.slice(66)).sort(),
    )
    for (const line of listed) {
      const [digest, name] = [line.slice(0, 64), line.slice(66)]
      const bytes = fs.readFileSync(path.join(root, 'scheme-folder', name))
      expect(digest).toBe(createHash('sha256').update(bytes).digest('hex'))
    }
  })

  it('changes the SHA256SUMS line when a definition file changes', () => {
    const root = repoWithMutableFolder()
    const sums = path.join(root, 'dist', 'SHA256SUMS')
    run('scripts/write-sha256sums.mjs', [], root)
    const before = fs.readFileSync(sums, 'utf8')
    fs.appendFileSync(path.join(root, 'scheme-folder', 'schemes', 'tlp@2.0.0.yaml'), '# edited\n')
    run('scripts/write-sha256sums.mjs', [], root)
    const changed = fs
      .readFileSync(sums, 'utf8')
      .split('\n')
      .filter((line, i) => line !== before.split('\n')[i])
    expect(changed).toHaveLength(1)
    expect(changed[0]).toContain('schemes/tlp@2.0.0.yaml')
  })

  it('refuses to compile an invalid suite', () => {
    const root = repoWithMutableFolder()
    const dir = path.join(root, 'scheme-folder', 'test-suites')
    fs.renameSync(path.join(dir, 'tlp-tests@1.0.0.yaml'), path.join(dir, 'tlp-tests@2.0.0.yaml'))
    const result = run('scripts/bundle-test-suites.mjs', [], root)
    expect(result.code).toBe(1)
    expect(result.err).toContain('refusing to build from invalid suites')
    expect(fs.existsSync(path.join(root, 'dist', 'test-suites'))).toBe(false)
  })

  it('refuses a definition that is not wrapped in its kind envelope', () => {
    const root = repoWithMutableFolder()
    const scheme = path.join(root, 'scheme-folder', 'schemes', 'tlp@2.0.0.yaml')
    // Drop the `scheme:` line and dedent its body so the file is bare.
    const bare = fs
      .readFileSync(scheme, 'utf-8')
      .split('\n')
      .slice(1)
      .map((line) => line.replace(/^ {2}/, ''))
      .join('\n')
    fs.writeFileSync(scheme, bare)

    expect(run('scripts/validate-folder.mjs', [], root).code).toBe(1)
    const formatted = run('scripts/fmt-folder.mjs', [], root)
    expect(formatted.code).not.toBe(0)
    expect(formatted.err).toContain('must be wrapped in a top-level `scheme:` key')
  })
})
