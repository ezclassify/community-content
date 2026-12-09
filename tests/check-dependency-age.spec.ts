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
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
 * The advisory source the guard asks (OSV's query shape). `advisories` maps
 * `name@version` to the records its query returns, `details` maps an id to the
 * record `GET /v1/vulns/{id}` returns, and `advisoryMode` makes the source
 * misbehave in the ways the guard must refuse.
 */
type Mode = 'ok' | 'down' | 'garbled' | 'array' | 'badvulns' | 'badtoken' | 'emptytoken' | 'endless'
let advisories: Record<string, Array<Record<string, unknown>>> = {}
let details: Record<string, unknown> = {}
let advisoryMode: Mode = 'ok'
let advisoryQueries: string[] = []
let advisoryServer: Server
let advisoryApi: string

beforeAll(async () => {
  advisoryServer = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const reply = (status: number, text: string): void => {
        res.writeHead(status, { 'content-type': 'application/json' }).end(text)
      }
      if (advisoryMode === 'down') return reply(503, '{}')
      if (advisoryMode === 'garbled') return reply(200, 'not json')
      if (advisoryMode === 'array') return reply(200, '[]')
      if (advisoryMode === 'badvulns') return reply(200, '{"vulns":"all"}')
      if (advisoryMode === 'badtoken') return reply(200, '{"vulns":[],"next_page_token":7}')
      if (advisoryMode === 'emptytoken') return reply(200, '{"vulns":[],"next_page_token":""}')
      if (advisoryMode === 'endless') return reply(200, '{"vulns":[],"next_page_token":"more"}')
      const detail = /^\/v1\/vulns\/(.+)$/.exec(req.url ?? '')
      if (detail) {
        const id = decodeURIComponent(detail[1])
        return id in details ? reply(200, JSON.stringify(details[id])) : reply(404, '{}')
      }
      const query = JSON.parse(body) as {
        version: string
        package: { name: string; ecosystem: string }
      }
      const key = `${query.package.name}@${query.version}`
      advisoryQueries.push(`${query.package.ecosystem} ${key}`)
      const vulns = advisories[key]
      reply(200, JSON.stringify(vulns ? { vulns } : {}))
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
  details = {}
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
          // The host's CI event, if any, must not leak a base into the tests.
          BASE_SHA: '',
          GITHUB_EVENT_PATH: '',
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
  type Locked = { name: string; version: string; integrity: string; origin?: string }

  function lockText(entries: Locked[]): string {
    const packages: Record<string, unknown> = { '': { name: 'fixture', version: '1.0.0' } }
    entries.forEach((entry, index) => {
      // A second record of one name lives in a nested install location.
      const where = entries.findIndex((other) => other.name === entry.name) === index
      const key = where
        ? `node_modules/${entry.name}`
        : `node_modules/host/node_modules/${entry.name}`
      packages[key] = {
        version: entry.version,
        integrity: entry.integrity,
        resolved: `${entry.origin ?? registry}/${entry.name}/-/${entry.name}-${entry.version}.tgz`,
      }
    })
    return JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages })
  }

  function git(dir: string, ...args: string[]): string {
    return execFileSync(
      'git',
      ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
  }

  /** Commit `lock` as the lockfile of `dir` (nothing when it is null) and return the commit. */
  function commitLock(dir: string, lock: Locked[] | null, message: string): string {
    if (lock === null) writeFileSync(resolve(dir, 'README'), message)
    else writeFileSync(resolve(dir, 'package-lock.json'), lockText(lock))
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '--allow-empty', '-m', message)
    return git(dir, 'rev-parse', 'HEAD')
  }

  /**
   * A throwaway repository whose `base` tag holds `base` as its lockfile (a
   * null base commits no lockfile) and whose HEAD holds `head`. Returns the
   * head lockfile path.
   */
  function repositoryWith(base: Locked[] | null, head: Locked[]): string {
    const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-base-'))
    git(dir, 'init', '-q')
    commitLock(dir, base, 'base')
    git(dir, 'tag', 'base')
    commitLock(dir, head, 'head')
    return resolve(dir, 'package-lock.json')
  }

  const withFix = (): Record<string, string> => ({
    EZCLASSIFY_DEPENDENCY_AGE_BASE_REF: 'base',
    EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
  })

  const CLEAN: Array<Record<string, unknown>> = []
  const upTo = (fixed: string): Array<Record<string, unknown>> => [{ introduced: '0' }, { fixed }]

  /** An OSV record: `name` is affected over the range `events`. */
  function osv(
    id: string,
    name: string,
    events: Array<Record<string, unknown>>,
    options: {
      type?: string
      extra?: Record<string, unknown>
      entry?: Record<string, unknown>
    } = {},
  ): Record<string, unknown> {
    return {
      id,
      affected: [
        {
          package: { name, ecosystem: 'npm' },
          ranges: [{ type: options.type ?? 'SEMVER', events }],
          ...options.entry,
        },
      ],
      ...options.extra,
    }
  }

  function young(name: string, ...versions: string[]): void {
    publishTimes[name] = Object.fromEntries(versions.map((v) => [v, isoDaysAgo(1)]))
  }

  /** `name` locked at 1.0.0 on the base and 1.0.1 on the head, with `found` advisories on 1.0.0. */
  function fixScenario(
    name: string,
    found: Array<Record<string, unknown>>,
    candidateAdvisories = CLEAN,
  ): Promise<{ status: number; output: string }> {
    young(name, '1.0.1')
    advisories[`${name}@1.0.0`] = found
    advisories[`${name}@1.0.1`] = candidateAdvisories
    const lockfile = repositoryWith(
      [{ name, version: '1.0.0', integrity: 'sha512-old' }],
      [{ name, version: '1.0.1', integrity: 'sha512-new' }],
    )
    return run(lockfile, withFix())
  }

  function refused(result: { status: number; output: string }): void {
    expect(result.status).toBe(1)
    expect(result.output).not.toContain('security fix:')
    expect(result.output).toContain('published less than 7 day(s) ago')
  }

  it('admits a young version whose advisories name a closing fix at or below it, and names each fix', async () => {
    const result = await fixScenario('fixed-lib', [
      osv('GHSA-aaaa-bbbb-cccc', 'fixed-lib', [{ introduced: '1.0.0' }, { fixed: '1.0.1' }]),
      osv('CVE-2026-0001', 'fixed-lib', upTo('1.0.1'), { type: 'ECOSYSTEM' }),
    ])
    expect(result.status).toBe(0)
    expect(result.output).toContain(
      'security fix: fixed-lib@1.0.1 replaces 1.0.0; GHSA-aaaa-bbbb-cccc fixed in 1.0.1, CVE-2026-0001 fixed in 1.0.1.',
    )
    expect(result.output).toContain('1 security fix(es) and 0 package(s) already locked')
    expect(advisoryQueries).toContain('npm fixed-lib@1.0.0')
  })

  it('completes an id-only advisory from the record endpoint and validates the detail strictly', async () => {
    const idOnly = async (name: string, id: string, detail: unknown) => {
      details[id] = detail
      return fixScenario(name, [{ id }])
    }
    const good = (name: string, id: string) => osv(id, name, upTo('1.0.1'))
    const admitted = await idOnly('idonly-ok', 'GHSA-0001', good('idonly-ok', 'GHSA-0001'))
    expect(admitted.status).toBe(0)
    // Withdrawn in the detail: not credited, so there is no fix.
    refused(
      await idOnly('idonly-gone', 'GHSA-0002', {
        ...good('idonly-gone', 'GHSA-0002'),
        withdrawn: '2026-11-01T00:00:00Z',
      }),
    )
    for (const [name, id, detail] of [
      ['idonly-id', 'GHSA-0003', good('idonly-id', 'GHSA-9999')],
      ['idonly-bare', 'GHSA-0004', { id: 'GHSA-0004' }],
      ['idonly-shape', 'GHSA-0005', { id: 'GHSA-0005', affected: 'all' }],
      ['idonly-withdrawn', 'GHSA-0006', { ...good('idonly-withdrawn', 'GHSA-0006'), withdrawn: 7 }],
    ] as Array<[string, string, unknown]>) {
      const result = await idOnly(name, id, detail)
      expect(result.status, name).toBe(1)
      expect(result.output).toContain(
        `the advisory source could not confirm a security fix for ${name}@1.0.1`,
      )
    }
  }, 60_000)

  it('refuses when the version it replaces has no advisory, or the advisory does not contain it', async () => {
    refused(await fixScenario('quiet-lib', CLEAN))
    refused(
      await fixScenario('elsewhere-lib', [
        osv('GHSA-1111', 'elsewhere-lib', [{ introduced: '0.1.0' }, { fixed: '0.5.0' }]),
      ]),
    )
    refused(await fixScenario('other-name', [osv('GHSA-1112', 'someone-else', upTo('1.0.1'))]))
  })

  it('refuses a fix that is missing: no fixed event, a fix above the candidate, or the candidate still affected', async () => {
    refused(await fixScenario('open-lib', [osv('GHSA-2221', 'open-lib', [{ introduced: '0' }])]))
    refused(await fixScenario('late-lib', [osv('GHSA-2222', 'late-lib', upTo('1.0.5'))]))
    refused(
      await fixScenario(
        'still-lib',
        [osv('GHSA-2223', 'still-lib', upTo('1.0.1'))],
        [osv('GHSA-2224', 'still-lib', [{ introduced: '1.0.1' }])],
      ),
    )
  })

  it('refuses last_affected, limit, GIT and versions-only entries as fix evidence', async () => {
    refused(
      await fixScenario('last-lib', [
        osv('GHSA-3331', 'last-lib', [{ introduced: '0' }, { last_affected: '1.0.0' }]),
      ]),
    )
    refused(
      await fixScenario('limit-lib', [
        osv('GHSA-3332', 'limit-lib', [
          { introduced: '0' },
          { fixed: '1.0.1' },
          { limit: '1.0.9' },
        ]),
      ]),
    )
    refused(
      await fixScenario('git-lib', [
        osv('GHSA-3333', 'git-lib', upTo('abcdef'), {
          type: 'GIT',
          entry: { versions: ['1.0.0'] },
        }),
      ]),
    )
    refused(
      await fixScenario('list-lib', [
        {
          id: 'GHSA-3334',
          affected: [{ package: { name: 'list-lib', ecosystem: 'npm' }, versions: ['1.0.0'] }],
        },
      ]),
    )
  })

  it('keeps a GIT-only entry under the window, even beside an advisory that proves a fix', async () => {
    const gitOnly = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
      id,
      affected: [
        {
          package: { name, ecosystem: 'npm' },
          ranges: [{ type: 'GIT', events: upTo('abcdef') }],
          ...extra,
        },
      ],
    })
    refused(await fixScenario('gitonly-lib', [gitOnly('GHSA-1301', 'gitonly-lib')]))
    refused(
      await fixScenario('gitbeside-lib', [
        osv('GHSA-1302', 'gitbeside-lib', upTo('1.0.1')),
        gitOnly('GHSA-1303', 'gitbeside-lib'),
      ]),
    )
    // A GIT-only entry whose versions list names the replaced version applies with no fix evidence.
    refused(
      await fixScenario('gitlisted-lib', [
        osv('GHSA-1304', 'gitlisted-lib', upTo('1.0.1')),
        gitOnly('GHSA-1305', 'gitlisted-lib', { versions: ['1.0.0'] }),
      ]),
    )
    // One that omits the replaced version does not apply.
    const omitted = await fixScenario('gitomitted-lib', [
      osv('GHSA-1306', 'gitomitted-lib', upTo('1.0.1')),
      gitOnly('GHSA-1307', 'gitomitted-lib', { versions: ['0.9.0'] }),
    ])
    expect(omitted.status).toBe(0)
  })

  it('ignores a package-less or other-package entry beside explicit fixed-release evidence', async () => {
    const record = osv('GHSA-1401', 'supplement-lib', upTo('1.0.1'))
    ;(record.affected as unknown[]).push(
      { ranges: [{ type: 'GIT', events: upTo('abcdef') }] },
      {
        package: { name: 'someone-else', ecosystem: 'npm' },
        ranges: [{ type: 'GIT', events: upTo('abcdef') }],
      },
      {
        package: { name: 'supplement-lib', ecosystem: 'PyPI' },
        ranges: [{ type: 'GIT', events: upTo('abcdef') }],
      },
    )
    const result = await fixScenario('supplement-lib', [record])
    expect(result.status).toBe(0)
    expect(result.output).toContain('GHSA-1401 fixed in 1.0.1')
    // A GIT range beside a SEMVER range in the matching entry is skipped.
    const beside = osv('GHSA-1402', 'beside-lib', upTo('1.0.1'))
    ;(beside.affected as Array<{ ranges: unknown[] }>)[0].ranges.push({
      type: 'GIT',
      events: upTo('abcdef'),
    })
    expect((await fixScenario('beside-lib', [beside])).status).toBe(0)
  })

  it('compares versions lists as semver and refuses a value that is not semver', async () => {
    const listed = (name: string, versions: string[]) =>
      osv(`GHSA-${name}`, name, upTo('1.0.1'), { entry: { versions } })
    // The candidate is listed once build metadata is ignored.
    refused(await fixScenario('build-lib', [listed('build-lib', ['1.0.0', '1.0.1+build.7'])]))
    refused(await fixScenario('junk-lib', [listed('junk-lib', ['1.0.0', 'not-a-version'])]))
    const admitted = await fixScenario('meta-lib', [listed('meta-lib', ['1.0.0+build.7'])])
    expect(admitted.status).toBe(0)
  })

  it('credits an advisory only for the public npm origin, deciding before OSV is asked', async () => {
    young('mirror-lib', '1.0.1')
    advisories['mirror-lib@1.0.0'] = [osv('GHSA-1501', 'mirror-lib', upTo('1.0.1'))]
    const mirror = registry.replace('127.0.0.1', 'localhost')
    const lockfile = repositoryWith(
      [{ name: 'mirror-lib', version: '1.0.0', integrity: 'sha512-old', origin: mirror }],
      [{ name: 'mirror-lib', version: '1.0.1', integrity: 'sha512-new', origin: mirror }],
    )
    const result = await run(lockfile, withFix())
    refused(result)
    expect(advisoryQueries).toEqual([])
    // The same change from the public origin is admitted.
    const pub = await fixScenario('public-lib', [osv('GHSA-1502', 'public-lib', upTo('1.0.1'))])
    expect(pub.status).toBe(0)
  })

  it('refuses when one of two advisories lacks fix evidence', async () => {
    refused(
      await fixScenario('half-lib', [
        osv('GHSA-4441', 'half-lib', upTo('1.0.1')),
        osv('GHSA-4442', 'half-lib', [{ introduced: '0' }]),
      ]),
    )
  })

  it('credits only the fix that closes the interval containing the replaced version', async () => {
    const twoIntervals = (last: Array<Record<string, unknown>>) => [
      { introduced: '0' },
      { fixed: '0.5.0' },
      { introduced: '0.9.0' },
      ...last,
    ]
    const admitted = await fixScenario('twice-lib', [
      osv('GHSA-5551', 'twice-lib', twoIntervals([{ fixed: '1.0.1' }])),
    ])
    expect(admitted.status).toBe(0)
    expect(admitted.output).toContain('GHSA-5551 fixed in 1.0.1')
    // The earlier interval's fix is below the candidate but closes another transition.
    refused(await fixScenario('opened-lib', [osv('GHSA-5552', 'opened-lib', twoIntervals([]))]))
    refused(
      await fixScenario('later-lib', [
        osv('GHSA-5553', 'later-lib', twoIntervals([{ fixed: '1.5.0' }])),
      ]),
    )
  })

  it('refuses when the candidate sits in another entry of the advisory for this package', async () => {
    const record = osv('GHSA-6661', 'entry-lib', upTo('1.0.1'))
    ;(record.affected as unknown[]).push({
      package: { name: 'entry-lib', ecosystem: 'npm' },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '1.0.1' }, { fixed: '1.0.9' }] }],
    })
    refused(await fixScenario('entry-lib', [record]))
  })

  it('refuses an entry for this package that cannot be evaluated', async () => {
    refused(
      await fixScenario('badver-lib', [
        osv('GHSA-7771', 'badver-lib', [{ introduced: '0' }, { fixed: 'not-semver' }]),
      ]),
    )
    const record = osv('GHSA-7772', 'unevaluable-lib', upTo('1.0.1'))
    ;(record.affected as unknown[]).push({
      package: { name: 'unevaluable-lib', ecosystem: 'npm' },
      ranges: [{ type: 'SEMVER', events: [{ introduced: '2.0.0' }, { last_affected: '2.1.0' }] }],
    })
    refused(await fixScenario('unevaluable-lib', [record]))
  })

  it('ignores a withdrawn advisory, alone or beside a real one', async () => {
    const withdrawn = { extra: { withdrawn: '2026-11-01T00:00:00Z' } }
    refused(
      await fixScenario('withdrawn-lib', [
        osv('GHSA-8881', 'withdrawn-lib', upTo('1.0.1'), withdrawn),
      ]),
    )
    const mixed = await fixScenario('mixed-lib', [
      osv('GHSA-8882', 'mixed-lib', [{ introduced: '0' }], withdrawn),
      osv('GHSA-8883', 'mixed-lib', upTo('1.0.1')),
    ])
    expect(mixed.status).toBe(0)
    expect(mixed.output).not.toContain('GHSA-8882')
  })

  it('refuses, naming the package, on an advisory source that is down, partial or malformed', async () => {
    const modes: Mode[] = [
      'down',
      'garbled',
      'array',
      'badvulns',
      'badtoken',
      'emptytoken',
      'endless',
    ]
    for (const mode of modes) {
      advisoryMode = mode
      const name = `unsure-${mode}-lib`
      const result = await fixScenario(name, [osv('GHSA-9991', name, upTo('1.0.1'))])
      expect(result.status, mode).toBe(1)
      expect(result.output).toContain(
        `the advisory source could not confirm a security fix for ${name}@1.0.1`,
      )
    }
  }, 60_000)

  it('refuses a young package that is new, or whose base is unreadable or absent', async () => {
    young('brand-new-lib', '1.0.0')
    const added = repositoryWith(
      [],
      [{ name: 'brand-new-lib', version: '1.0.0', integrity: 'sha512-n' }],
    )
    refused(await run(added, withFix()))
    expect(advisoryQueries).toEqual([])

    young('nobase-lib', '1.0.1')
    advisories['nobase-lib@1.0.0'] = [osv('GHSA-1010', 'nobase-lib', upTo('1.0.1'))]
    const unreadable = repositoryWith(null, [
      { name: 'nobase-lib', version: '1.0.1', integrity: 'sha512-n' },
    ])
    refused(await run(unreadable, withFix()))
    refused(await run(unreadable, { EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi }))
  })

  it('takes the replaced version only from the same lockfile', async () => {
    young('split-lib', '1.0.1')
    advisories['split-lib@1.0.0'] = [osv('GHSA-1111-split', 'split-lib', upTo('1.0.1'))]
    const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-base-'))
    git(dir, 'init', '-q')
    mkdirSync(resolve(dir, 'other'))
    writeFileSync(
      resolve(dir, 'other/package-lock.json'),
      lockText([{ name: 'split-lib', version: '1.0.0', integrity: 'sha512-old' }]),
    )
    commitLock(dir, [], 'base')
    git(dir, 'tag', 'base')
    commitLock(dir, [{ name: 'split-lib', version: '1.0.1', integrity: 'sha512-new' }], 'head')
    refused(await run(resolve(dir, 'package-lock.json'), withFix()))
  })

  it('uses BASE_SHA when no base ref is configured', async () => {
    young('basesha-lib', '1.0.1')
    advisories['basesha-lib@1.0.0'] = [osv('GHSA-1212', 'basesha-lib', upTo('1.0.1'))]
    const lockfile = repositoryWith(
      [{ name: 'basesha-lib', version: '1.0.0', integrity: 'sha512-old' }],
      [{ name: 'basesha-lib', version: '1.0.1', integrity: 'sha512-new' }],
    )
    const result = await run(lockfile, {
      EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
      BASE_SHA: 'base',
    })
    expect(result.status).toBe(0)
    expect(result.output).toContain('security fix: basesha-lib@1.0.1')
  })

  it('admits a young artifact the base already holds with the same identity, asking no advisory source', async () => {
    young('locked-lib', '2.0.0')
    const held = [{ name: 'locked-lib', version: '2.0.0', integrity: 'sha512-same' }]
    const result = await run(repositoryWith(held, held), withFix())
    expect(result.status).toBe(0)
    expect(result.output).toContain('0 security fix(es) and 1 package(s) already locked')
    expect(advisoryQueries).toEqual([])
  })

  it('refuses a young version the base locks under the same number but another integrity or origin', async () => {
    young('swapped-lib', '2.0.0')
    const before = { name: 'swapped-lib', version: '2.0.0', integrity: 'sha512-before' }
    refused(
      await run(repositoryWith([before], [{ ...before, integrity: 'sha512-after' }]), withFix()),
    )
    refused(
      await run(
        repositoryWith(
          [before],
          [{ ...before, origin: registry.replace('127.0.0.1', 'localhost') }],
        ),
        withFix(),
      ),
    )
  })

  it('judges two artifacts of one name and version on their own identities', async () => {
    young('twin-lib', '1.0.1')
    const twin = (integrity: string) => ({ name: 'twin-lib', version: '1.0.1', integrity })
    const result = await run(
      repositoryWith([twin('sha512-same')], [twin('sha512-other'), twin('sha512-same')]),
      withFix(),
    )
    expect(result.status).toBe(1)
    expect(result.output).toContain('twin-lib@1.0.1 published')
  })

  it('judges a fix against a base lockfile on disk, which admits nothing by holding it', async () => {
    const write = (entries: Locked[]): string => {
      const dir = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-file-'))
      const file = resolve(dir, 'package-lock.json')
      writeFileSync(file, lockText(entries))
      return file
    }
    const fileBase = (file: string): Record<string, string> => ({
      EZCLASSIFY_DEPENDENCY_AGE_BASE_LOCKFILE: file,
      EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
    })
    young('filefix-lib', '1.0.1')
    advisories['filefix-lib@1.0.0'] = [osv('GHSA-1601', 'filefix-lib', upTo('1.0.1'))]
    const base = write([{ name: 'filefix-lib', version: '1.0.0', integrity: 'sha512-old' }])
    const head = write([{ name: 'filefix-lib', version: '1.0.1', integrity: 'sha512-new' }])
    const fixed = await run(head, { ...fileBase(base) })
    expect(fixed.status, fixed.output).toBe(0)
    expect(fixed.output).toContain('security fix: filefix-lib@1.0.1 replaces 1.0.0')

    young('fileheld-lib', '2.0.0')
    const held = write([{ name: 'fileheld-lib', version: '2.0.0', integrity: 'sha512-same' }])
    const unchanged = await run(held, { ...fileBase(held) })
    refused(unchanged)

    const missing = await run(held, { ...fileBase(`${held}.absent`) })
    refused(missing)
    expect(missing.output).toContain('could not be read')
  })

  describe('base commit from the CI event', () => {
    /** An origin whose main moved on to a head that already holds 1.0.1, and the event naming the commit before that. */
    function eventScenario(name: string): {
      lockfile: string
      baseSha: string
      advancedSha: string
      eventFile: (body: unknown) => string
    } {
      young(name, '1.0.1')
      advisories[`${name}@1.0.0`] = [osv('GHSA-2020', name, upTo('1.0.1'))]
      const origin = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-origin-'))
      git(origin, 'init', '-q')
      const baseSha = commitLock(
        origin,
        [{ name, version: '1.0.0', integrity: 'sha512-old' }],
        'base',
      )
      // The base branch has advanced to a lockfile that already holds the candidate.
      const advancedSha = commitLock(
        origin,
        [{ name, version: '1.0.1', integrity: 'sha512-new' }],
        'advanced',
      )
      const local = mkdtempSync(resolve(tmpdir(), 'ezclassify-dependency-age-local-'))
      git(local, 'init', '-q')
      git(local, 'remote', 'add', 'origin', origin)
      commitLock(local, [{ name, version: '1.0.1', integrity: 'sha512-new' }], 'head')
      const eventFile = (body: unknown): string => {
        const file = resolve(mkdtempSync(resolve(tmpdir(), 'ezclassify-event-')), 'event.json')
        writeFileSync(file, JSON.stringify(body))
        return file
      }
      return { lockfile: resolve(local, 'package-lock.json'), baseSha, advancedSha, eventFile }
    }

    it('compares the event commit, fetched by SHA, even after the base branch has advanced', async () => {
      const { lockfile, baseSha, eventFile } = eventScenario('event-lib')
      const env = (file: string) => ({
        EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
        GITHUB_EVENT_PATH: file,
        GITHUB_BASE_REF: 'master',
      })
      const pull = await run(lockfile, env(eventFile({ pull_request: { base: { sha: baseSha } } })))
      expect(pull.status).toBe(0)
      expect(pull.output).toContain('security fix: event-lib@1.0.1 replaces 1.0.0')
      expect(pull.output).toContain('1 security fix(es) and 0 package(s) already locked')
      const push = await run(lockfile, env(eventFile({ before: baseSha })))
      expect(push.status).toBe(0)
      expect(push.output).toContain('security fix: event-lib@1.0.1')
    })

    it('reads a pull request event only through its base, never its before', async () => {
      // A pull request's `before` is its previous head, which already holds the candidate.
      const { lockfile, advancedSha, eventFile } = eventScenario('prbefore-lib')
      const result = await run(lockfile, {
        EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
        GITHUB_EVENT_PATH: eventFile({ pull_request: { base: {} }, before: advancedSha }),
      })
      refused(result)
      expect(result.output).toContain('no readable base commit')
    })

    it('admits nothing early, with one plain line, when the event gives no readable commit', async () => {
      const { lockfile, eventFile } = eventScenario('noevent-lib')
      const zeros = '0'.repeat(40)
      for (const body of [
        { before: zeros },
        { before: 'main' },
        { pull_request: { base: { sha: 'f'.repeat(40) } } },
      ]) {
        const result = await run(lockfile, {
          EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API: advisoryApi,
          GITHUB_EVENT_PATH: eventFile(body),
        })
        refused(result)
        expect(result.output).toContain('no readable base commit')
      }
    })
  })
})
