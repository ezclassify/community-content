/**
 * Contract tests for `scripts/check-dependency-age.mjs`, the third-party
 * publish-date quarantine and trusted first-party registry exemption.
 *
 * Hermetic: the guard is pointed at a throwaway lockfile whose `resolved`
 * URLs name a local http server standing in for a registry, so no test
 * reaches the network.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const guard = resolve(repositoryRoot, 'scripts/check-dependency-age.mjs')

const DAY_MS = 86_400_000
const publishTimes: Record<string, Record<string, string>> = {}

/** Per-request delay the fake registry applies, in milliseconds. */
let responseDelayMs = 0

/** Requests the fake registry is holding open right now, and the peak seen. */
let inFlight = 0
let peakInFlight = 0

let server: Server
let registry: string

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString()
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1))
    const times = publishTimes[name]
    if (!times) {
      res.writeHead(404).end('{}')
      return
    }
    inFlight += 1
    peakInFlight = Math.max(peakInFlight, inFlight)
    const answer = (): void => {
      inFlight -= 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ name, time: times }))
    }
    if (responseDelayMs > 0) setTimeout(answer, responseDelayMs)
    else answer()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('fake registry did not bind a port')
  registry = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done())))
})

/**
 * The advisory source the guard asks (OSV's query shape). `advisoryAnswer`
 * maps `name@version` to the vulnerability records returned for it; a
 * `next_page_token` on a record list is not needed, pagination is driven by
 * `advisoryPages`.
 */
let advisories: Record<string, Array<Record<string, unknown>>> = {}
let advisoryPages: Record<string, Array<Array<Record<string, unknown>>>> = {}
let advisoryMode: 'ok' | 'down' | 'malformed' = 'ok'
let advisoryQueries: string[] = []
let advisoryServer: Server
let advisoryApi: string

beforeAll(async () => {
  advisoryServer = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      if (advisoryMode === 'down') {
        res.writeHead(503).end('{}')
        return
      }
      if (advisoryMode === 'malformed') {
        res.writeHead(200).end('not json')
        return
      }
      const query = JSON.parse(body) as {
        version: string
        package: { name: string; ecosystem: string }
        page_token?: string
      }
      const key = `${query.package.name}@${query.version}`
      advisoryQueries.push(`${query.package.ecosystem} ${key}`)
      const pages = advisoryPages[key]
      let answer: Record<string, unknown>
      if (pages) {
        const index = query.page_token === undefined ? 0 : Number(query.page_token)
        answer = {
          vulns: pages[index],
          ...(index + 1 < pages.length ? { next_page_token: String(index + 1) } : {}),
        }
      } else {
        const vulns = advisories[key]
        answer = vulns ? { vulns } : {}
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(answer))
    })
  })
  await new Promise<void>((done) => advisoryServer.listen(0, '127.0.0.1', done))
  const address = advisoryServer.address()
  if (address === null || typeof address === 'string')
    throw new Error('fake advisory source did not bind a port')
  advisoryApi = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await new Promise<void>((done, fail) => advisoryServer.close((err) => (err ? fail(err) : done())))
})

beforeEach(() => {
  advisories = {}
  advisoryPages = {}
  advisoryMode = 'ok'
  advisoryQueries = []
})

/**
 * Write a lockfile naming the given packages and return its path. Each entry
 * is `[name, version]`; `resolved` points at the fake registry unless
 * `resolved: null` is passed, which omits the field the way a
 * `--package-lock-only` resolve does for most entries.
 */
function lockfileWith(entries: Array<[string, string, { resolved?: string | null }?]>): string {
  const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-'))
  const packages: Record<string, unknown> = {
    '': { name: 'fixture', version: '1.0.0' },
  }
  for (const [name, version, options] of entries) {
    const resolved =
      options?.resolved === null
        ? undefined
        : (options?.resolved ?? `${registry}/${name}/-/${name}-${version}.tgz`)
    packages[`node_modules/${name}`] = { version, ...(resolved ? { resolved } : {}) }
  }
  const path = resolve(dir, 'package-lock.json')
  writeFileSync(path, JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages }))
  return path
}

/**
 * Run the guard against a lockfile.
 *
 * Asynchronous on purpose: the fake registry is served from this same
 * process, so a synchronous spawn would block the event loop and the guard's
 * fetch would never be answered.
 */
function run(
  lockfile: string,
  envOverrides: Record<string, string> = {},
): Promise<{ status: number; output: string }> {
  return new Promise((settle) => {
    execFile(
      process.execPath,
      [guard],
      {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          EZCLASSIFY_DEPENDENCY_AGE_LOCKFILE: lockfile,
          EZCLASSIFY_DEPENDENCY_AGE_REGISTRY: registry,
          // Declares the fake registry as first-party by default so most
          // tests can exercise the exemption without touching the host's
          // npm config. The impostor-registry test overrides this to a
          // registry the entry does NOT resolve from, which is the case the
          // exemption must reject.
          EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES: registry,
          ...envOverrides,
        },
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const status = error === null ? 0 : ((error as { code?: number }).code ?? 1)
        settle({ status, output: `${stdout}${stderr}` })
      },
    )
  })
}

describe('third-party dependency quarantine guard', () => {
  it('asks the registry about many packages concurrently, not one round trip at a time', async () => {
    const names = Array.from({ length: 16 }, (_, index) => `slow-lib-${index}`)
    for (const name of names) publishTimes[name] = { '1.0.0': isoDaysAgo(30) }
    const lockfile = lockfileWith(names.map((name) => [name, '1.0.0'] as [string, string]))

    // Held open long enough that a serial guard could only ever have one
    // request outstanding. Counting them at the server is deterministic where
    // timing the whole run is not.
    responseDelayMs = 50
    peakInFlight = 0
    const result = await run(lockfile)
    responseDelayMs = 0

    expect(result.status).toBe(0)
    expect(peakInFlight).toBeGreaterThan(1)
  })

  it('accepts a third-party package published outside the window', async () => {
    publishTimes['settled-lib'] = { '1.2.3': isoDaysAgo(30) }
    const result = await run(lockfileWith([['settled-lib', '1.2.3']]))
    expect(result.status).toBe(0)
    expect(result.output).toContain('Dependency quarantine passed')
  })

  it('rejects a third-party package published inside the window', async () => {
    publishTimes['fresh-lib'] = { '9.9.9': isoDaysAgo(1) }
    const result = await run(lockfileWith([['fresh-lib', '9.9.9']]))
    expect(result.status).toBe(1)
    expect(result.output).toContain('fresh-lib@9.9.9')
    expect(result.output).toContain('published less than 7 day(s) ago')
  })

  it('exempts a first-party package served from a trusted registry', async () => {
    // Trusted first-party packages are exempt from the third-party window,
    // including a version published moments ago.
    publishTimes['@ezclassify/rest-client'] = { '1.0.0': new Date().toISOString() }
    const result = await run(lockfileWith([['@ezclassify/rest-client', '1.0.0']]))
    expect(result.status).toBe(0)
    expect(result.output).toContain('Dependency quarantine passed')
  })

  it('exempts a first-party package with no resolved URL, the shape deps:relock normalizes to', async () => {
    // `deps:relock --normalize` deliberately strips `resolved`/`integrity`
    // from first-party lockfile entries so the committed lockfile carries no
    // machine-local registry URL. The guard must still recognize these as
    // ours via the configured first-party registry, not treat the missing
    // `resolved` as grounds to check them.
    publishTimes['@ezclassify/normalized'] = { '1.0.0': new Date().toISOString() }
    const result = await run(
      lockfileWith([['@ezclassify/normalized', '1.0.0', { resolved: null }]]),
    )
    expect(result.status).toBe(0)
    expect(result.output).toContain('Dependency quarantine passed')
  })

  it('CATCHES an @ezclassify-named package served from a registry that is not first-party', async () => {
    // Exemption requires both a first-party package name and a trusted
    // registry origin. A matching name from an untrusted registry remains
    // subject to quarantine.
    publishTimes['@ezclassify/impostor'] = { '1.0.0': isoDaysAgo(1) }
    const result = await run(
      lockfileWith([['@ezclassify/impostor', '1.0.0']]),
      // The entry resolves from the fake registry, but this run declares a
      // DIFFERENT registry as first-party, so the name match alone must not
      // exempt it.
      { EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES: 'https://not-the-real-registry.example' },
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('@ezclassify/impostor@1.0.0')
    expect(result.output).toContain('published less than 7 day(s) ago')
  })

  it('exempts a first-party entry when public npm is the configured scope registry', async () => {
    // A refusal falls back to the fake default registry, so this check never
    // needs to fetch package availability from public npm.
    publishTimes['@ezclassify/pinned-origin'] = { '1.0.0': isoDaysAgo(1) }
    const result = await run(
      lockfileWith([['@ezclassify/pinned-origin', '1.0.0', { resolved: null }]]),
      { EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES: 'https://registry.npmjs.org' },
    )
    expect(result.status).toBe(0)
    expect(result.output).toContain('Dependency quarantine passed')

    const pinned = await run(
      lockfileWith([
        [
          '@ezclassify/pinned-origin',
          '1.0.0',
          {
            resolved:
              'https://registry.npmjs.org/@ezclassify/pinned-origin/-/pinned-origin-1.0.0.tgz',
          },
        ],
      ]),
      { EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES: 'https://registry.npmjs.org' },
    )
    expect(pinned.status).toBe(0)
    const npmDirectory = mkdtempSync(resolve(tmpdir(), 'ezclassify-npm-config-'))
    const npm = resolve(npmDirectory, 'npm')
    writeFileSync(
      npm,
      `#!/bin/sh\nif [ "$3" = "@ezclassify:registry" ]; then echo undefined; else echo ${registry}; fi\n`,
    )
    chmodSync(npm, 0o755)
    const defaultRegistry = await run(lockfileWith([['@ezclassify/pinned-origin', '1.0.0']]), {
      EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES: '',
      PATH: `${npmDirectory}:${process.env.PATH}`,
    })
    expect(defaultRegistry.status).toBe(0)
    expect(defaultRegistry.output).toContain('Dependency quarantine passed')
  })

  it('checks entries that carry no resolved URL', async () => {
    // A lockfile entry without `resolved` still identifies a package whose
    // version must pass quarantine, including nested dependency entries.
    publishTimes['lock-only-lib'] = { '3.0.0': isoDaysAgo(1) }
    const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-'))
    const path = resolve(dir, 'package-lock.json')
    writeFileSync(
      path,
      JSON.stringify({
        name: 'fixture',
        lockfileVersion: 3,
        packages: {
          '': { name: 'fixture', version: '1.0.0' },
          'libs/demo': { name: 'demo', version: '1.0.0' },
          'libs/demo/node_modules/lock-only-lib': { version: '3.0.0' },
        },
      }),
    )
    const result = await run(path)
    expect(result.status).toBe(1)
    expect(result.output).toContain('lock-only-lib@3.0.0')
  })

  it('fails when the registry reports no publish date for a version', async () => {
    publishTimes['silent-lib'] = { '1.0.0': isoDaysAgo(30) }
    const result = await run(lockfileWith([['silent-lib', '2.0.0']]))
    expect(result.status).toBe(1)
    expect(result.output).toContain('no publish date for silent-lib@2.0.0')
  })

  it('fails loudly when the registry cannot be reached, without discarding a violation found alongside it', async () => {
    // An unreachable registry must not suppress violations found for other
    // packages in the same lockfile.
    publishTimes['fresh-lib-2'] = { '4.4.4': isoDaysAgo(1) }
    const path = resolve(
      mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-')),
      'package-lock.json',
    )
    writeFileSync(
      path,
      JSON.stringify({
        name: 'fixture',
        lockfileVersion: 3,
        packages: {
          '': { name: 'fixture', version: '1.0.0' },
          // Points at a port nothing is listening on.
          'node_modules/unreachable-lib': {
            version: '1.2.3',
            resolved: 'http://127.0.0.1:1/unreachable-lib/-/unreachable-lib-1.2.3.tgz',
          },
          'node_modules/fresh-lib-2': {
            version: '4.4.4',
            resolved: `${registry}/fresh-lib-2/-/fresh-lib-2-4.4.4.tgz`,
          },
        },
      }),
    )
    const result = await run(path)
    expect(result.status).toBe(1)
    expect(result.output).toContain('Could not reach http://127.0.0.1:1')
    // The real violation, found after the unreachable entry, must still be
    // reported rather than being swallowed by the earlier failure.
    expect(result.output).toContain('fresh-lib-2@4.4.4')
    expect(result.output).toContain('published less than 7 day(s) ago')
  })

  it('errors loudly on a differently-named first-party trust env var instead of silently ignoring it', async () => {
    publishTimes['settled-lib'] = { '1.2.3': isoDaysAgo(30) }
    const result = await run(lockfileWith([['settled-lib', '1.2.3']]), {
      // A plausible typo in the recognized trust variable must be reported
      // rather than treated as an unset configuration.
      EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRY: registry,
    })
    expect(result.status).toBe(1)
    expect(result.output).toContain('Unrecognized first-party trust env var')
    expect(result.output).toContain('EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRY')
  })
})

describe('dependency quarantine guard, packages already on the base and security fixes', () => {
  type Locked = Array<[string, string, string]>

  function lockText(entries: Locked): string {
    const packages: Record<string, unknown> = { '': { name: 'fixture', version: '1.0.0' } }
    for (const [name, version, integrity] of entries) {
      packages[`node_modules/${name}`] = {
        version,
        integrity,
        resolved: `${registry}/${name}/-/${name}-${version}.tgz`,
      }
    }
    return JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages })
  }

  /**
   * A throwaway repository whose `base` tag holds `base` as its lockfile (a
   * null base commits no lockfile) and whose HEAD holds `head`. Returns the
   * head lockfile path.
   */
  function repositoryWith(base: Locked | null, head: Locked): string {
    const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-base-'))
    const git = (...args: string[]): void => {
      execFileSync(
        'git',
        ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
        { stdio: 'ignore' },
      )
    }
    git('init', '-q')
    const lockfile = resolve(dir, 'package-lock.json')
    if (base === null) {
      writeFileSync(resolve(dir, 'README'), 'base')
      git('add', '.')
    } else {
      writeFileSync(lockfile, lockText(base))
      git('add', 'package-lock.json')
    }
    git('commit', '-q', '-m', 'base')
    git('tag', 'base')
    writeFileSync(lockfile, lockText(head))
    git('add', 'package-lock.json')
    git('commit', '-q', '--allow-empty', '-m', 'head')
    return lockfile
  }

  const withFix = {
    EZCLASSIFY_DEPENDENCY_AGE_BASE_REF: 'base',
    get EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API() {
      return advisoryApi
    },
  }

  function youngPackage(name: string, ...versions: string[]): void {
    publishTimes[name] = Object.fromEntries(versions.map((v) => [v, isoDaysAgo(1)]))
  }

  it('admits a young version that replaces an affected one and has no advisories, and names the advisories', async () => {
    youngPackage('fixed-lib', '1.0.1')
    advisories['fixed-lib@1.0.0'] = [{ id: 'GHSA-aaaa-bbbb-cccc' }, { id: 'CVE-2026-0001' }]
    const lockfile = repositoryWith(
      [['fixed-lib', '1.0.0', 'sha512-old']],
      [['fixed-lib', '1.0.1', 'sha512-new']],
    )
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(0)
    expect(result.output).toContain(
      'security fix: fixed-lib@1.0.1 replaces 1.0.0 and clears CVE-2026-0001, GHSA-aaaa-bbbb-cccc',
    )
    expect(result.output).toContain('1 security fix(es) and 0 package(s) already locked')
    expect(advisoryQueries).toContain('npm fixed-lib@1.0.0')
  })

  it('refuses a young version when the version it replaces has no advisory', async () => {
    youngPackage('quiet-lib', '1.0.1')
    const lockfile = repositoryWith(
      [['quiet-lib', '1.0.0', 'sha512-old']],
      [['quiet-lib', '1.0.1', 'sha512-new']],
    )
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(1)
    expect(result.output).toContain('quiet-lib@1.0.1')
  })

  it('refuses a young version that is itself still affected', async () => {
    youngPackage('still-lib', '1.0.1')
    advisories['still-lib@1.0.0'] = [{ id: 'GHSA-1111' }]
    advisories['still-lib@1.0.1'] = [{ id: 'GHSA-2222' }]
    const lockfile = repositoryWith(
      [['still-lib', '1.0.0', 'sha512-old']],
      [['still-lib', '1.0.1', 'sha512-new']],
    )
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(1)
    expect(result.output).toContain('still-lib@1.0.1')
  })

  it('refuses a young package that is new, with no base entry to replace', async () => {
    youngPackage('brand-new-lib', '1.0.0')
    const lockfile = repositoryWith([], [['brand-new-lib', '1.0.0', 'sha512-new']])
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(1)
    expect(result.output).toContain('brand-new-lib@1.0.0')
    expect(advisoryQueries).toEqual([])
  })

  it('refuses a young version when the base lockfile cannot be read or no base ref is given', async () => {
    youngPackage('nobase-lib', '1.0.1')
    advisories['nobase-lib@1.0.0'] = [{ id: 'GHSA-3333' }]
    const unreadable = repositoryWith(null, [['nobase-lib', '1.0.1', 'sha512-new']])
    const noLockfile = await run(unreadable, { ...withFix })
    expect(noLockfile.status).toBe(1)
    expect(noLockfile.output).toContain('nobase-lib@1.0.1')

    const noRef = await run(unreadable, {
      EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
      EZCLASSIFY_DEPENDENCY_AGE_BASE_REF: '',
      BASE_SHA: '',
    })
    expect(noRef.status).toBe(1)
    expect(noRef.output).toContain('nobase-lib@1.0.1')
  })

  it('uses BASE_SHA when no base ref is configured', async () => {
    youngPackage('basesha-lib', '1.0.1')
    advisories['basesha-lib@1.0.0'] = [{ id: 'GHSA-4444' }]
    const lockfile = repositoryWith(
      [['basesha-lib', '1.0.0', 'sha512-old']],
      [['basesha-lib', '1.0.1', 'sha512-new']],
    )
    const result = await run(lockfile, {
      EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
      EZCLASSIFY_DEPENDENCY_AGE_BASE_REF: '',
      BASE_SHA: 'base',
    })
    expect(result.status).toBe(0)
    expect(result.output).toContain('security fix: basesha-lib@1.0.1')
  })

  it('ignores withdrawn advisories and reads every page of the rest', async () => {
    youngPackage('withdrawn-lib', '1.0.1')
    advisories['withdrawn-lib@1.0.0'] = [{ id: 'GHSA-5555', withdrawn: '2026-01-01T00:00:00Z' }]
    const withdrawnOnly = repositoryWith(
      [['withdrawn-lib', '1.0.0', 'sha512-old']],
      [['withdrawn-lib', '1.0.1', 'sha512-new']],
    )
    const refused = await run(withdrawnOnly, { ...withFix })
    expect(refused.status).toBe(1)

    youngPackage('paged-lib', '1.0.1')
    advisoryPages['paged-lib@1.0.0'] = [
      [{ id: 'GHSA-6666', withdrawn: '2026-01-01T00:00:00Z' }],
      [{ id: 'GHSA-7777' }],
    ]
    const paged = repositoryWith(
      [['paged-lib', '1.0.0', 'sha512-old']],
      [['paged-lib', '1.0.1', 'sha512-new']],
    )
    const admitted = await run(paged, { ...withFix })
    expect(admitted.status).toBe(0)
    expect(admitted.output).toContain('clears GHSA-7777')
    expect(admitted.output).not.toContain('GHSA-6666')
  })

  it('refuses, naming the package, when the advisory source is down or answers nonsense', async () => {
    youngPackage('unsure-lib', '1.0.1')
    const lockfile = repositoryWith(
      [['unsure-lib', '1.0.0', 'sha512-old']],
      [['unsure-lib', '1.0.1', 'sha512-new']],
    )
    for (const mode of ['down', 'malformed'] as const) {
      advisoryMode = mode
      const result = await run(lockfile, { ...withFix })
      expect(result.status).toBe(1)
      expect(result.output).toContain('the advisory source could not confirm a security fix')
      expect(result.output).toContain('unsure-lib@1.0.1')
    }
  })

  it('admits a young version the base already locks with the same integrity, without asking the advisory source', async () => {
    youngPackage('locked-lib', '2.0.0')
    const lockfile = repositoryWith(
      [['locked-lib', '2.0.0', 'sha512-same']],
      [['locked-lib', '2.0.0', 'sha512-same']],
    )
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(0)
    expect(result.output).toContain('0 security fix(es) and 1 package(s) already locked')
    expect(advisoryQueries).toEqual([])
  })

  it('refuses a young version the base locks under the same number but a different integrity', async () => {
    youngPackage('swapped-lib', '2.0.0')
    const lockfile = repositoryWith(
      [['swapped-lib', '2.0.0', 'sha512-before']],
      [['swapped-lib', '2.0.0', 'sha512-after']],
    )
    const result = await run(lockfile, { ...withFix })
    expect(result.status).toBe(1)
    expect(result.output).toContain('swapped-lib@2.0.0')
  })
})
