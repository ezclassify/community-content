#!/usr/bin/env node
/**
 * Dependency quarantine gate.
 *
 * Refuses third-party packages that were published inside a quarantine window,
 * so a freshly compromised release has to sit on the registry for a while
 * before it can enter this repository's dependency tree.
 *
 * This is deliberately NOT npm's `min-release-age` setting. That setting is
 * tree-wide with no way to exempt a scope, so putting it in a committed
 * `.npmrc` also quarantines our own first-party packages: a package published
 * minutes ago fails to install with ETARGET, which breaks the ordinary
 * cross-repository loop of publishing a library and refreshing its consumer.
 * The window belongs on third-party intake only, so the check lives here where
 * it can tell the two apart.
 *
 * Reads the lockfile rather than the manifests: the lockfile names the exact
 * versions that would be installed, including transitive ones, which is the set
 * that actually matters.
 *
 * The gate judges what a change brings into the tree. An npm artifact is
 * identified by its name, version, registry origin and integrity, so two
 * records that differ in any of those are two artifacts and each is checked. An
 * artifact inside the window that the base lockfile already holds with that same
 * identity is not entering in this change and is admitted without a query; it
 * was judged when it entered. Without a readable base this admits nothing.
 *
 * An artifact inside the window is otherwise admitted only as a security fix,
 * and only on affirmative evidence. Only an artifact from the public npm
 * origin (the origin of `--registry`, default https://registry.npmjs.org)
 * qualifies, and so must the artifact it replaces; the `@ezclassify` first-party
 * registries are not a declaration of a mirror. An artifact from any other
 * origin keeps the ordinary window, and OSV is not asked about it. The replaced
 * versions are those this same lockfile held on the base, from the candidate's
 * registry origin, and no longer holds; no other lockfile is consulted. The
 * candidate needs an integrity and a semantic version (npm orders versions as
 * semver, `scripts/lib/semver.mjs`). OSV supplies the records for each replaced
 * version; a record without `affected` is completed from `GET /v1/vulns/{id}`
 * and that detail is validated like a query record. Withdrawn records are
 * dropped. An advisory counts when an `affected` entry names exactly this
 * package and the npm ecosystem (an entry with no `package`, or for another
 * package or ecosystem, is ignored) and contains the replaced version by this
 * gate's own evaluation of `versions` and ranges. `versions` values are
 * compared as semantic versions, so build metadata does not distinguish them.
 * At least one advisory must count, and for each the evidence is the `fixed`
 * event that closes the SEMVER or ECOSYSTEM interval containing the replaced
 * version, at or below the candidate, with the candidate outside every range and
 * `versions` list of every entry for this package in that advisory. A range of
 * another type, such as GIT, beside a SEMVER or ECOSYSTEM range is skipped. The
 * advisory is unresolved, and the artifact keeps the ordinary window, when an
 * entry for this package has an open interval, `last_affected`, `limit`, an
 * event or `versions` value that is not semver, a range with no `introduced`
 * event, or no range of a supported type and no `versions` list (GIT only); or
 * when a `versions` list is the only evidence that the replaced version is
 * affected. A GIT-only entry whose `versions` list omits the replaced version
 * does not apply. An advisory is unrelated only when every entry for this
 * package evaluates and none contains the replaced version. OSV must also hold
 * no active advisory for the candidate. The admission line names each advisory
 * with the fixed version that covers the candidate. A new package, an
 * unreadable base, no base, or an OSV answer that is malformed or incomplete
 * (wrong envelope, bad continuation token, too many pages, unreachable) leaves
 * the package refused. OSV is asked only about artifacts that are inside the
 * window.
 *
 * The base is the merge base of HEAD and `--base-ref`. With no base ref flag,
 * env or `BASE_SHA`, the base is read from the CI event file named by
 * `GITHUB_EVENT_PATH`: `pull_request.base.sha` for pull request events, `before`
 * for push events (an all-zero or malformed value is ignored). That exact commit
 * is used, never the moving tip of a branch, and is fetched by SHA from `origin`
 * when the checkout lacks it. When it cannot be read there is no base.
 * The package-lock records an integrity for every registry package, so the
 * identity check always has one.
 *
 * `--base-lockfile` names a lockfile on disk as the base instead, and replaces
 * any ref. `deps:relock` passes the lockfile its cutoff resolve wrote (see
 * `select-security-fixes.mjs`), so a repository whose lockfile is regenerated
 * still has a replaced version to judge a fix against. A base from a file was
 * never judged by this gate, so it supplies replaced versions only: holding the
 * same artifact admits nothing. A file that cannot be read admits nothing early.
 *
 * Usage:
 *
 *     node scripts/check-dependency-age.mjs [--days=N] [--lockfile=PATH] [--registry=URL] [--first-party-registry=URL,URL] [--base-ref=REF] [--base-lockfile=PATH] [--advisory-api=URL]
 *
 * Each flag also has an environment form, which is what the tests use:
 * `EZCLASSIFY_DEPENDENCY_AGE_DAYS`, `EZCLASSIFY_DEPENDENCY_AGE_LOCKFILE`,
 * `EZCLASSIFY_DEPENDENCY_AGE_REGISTRY` (the registry asked about an entry whose
 * lockfile record carries no `resolved` URL), and
 * `EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES` (comma-separated origins
 * trusted to serve `@ezclassify/*`; see `resolveFirstPartyRegistries`),
 * `EZCLASSIFY_DEPENDENCY_AGE_BASE_REF` (the pull request's base commit;
 * `BASE_SHA`, then the CI event file, are used when it is absent),
 * `EZCLASSIFY_DEPENDENCY_AGE_BASE_LOCKFILE` (a base lockfile on disk), and
 * `EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API` (the OSV endpoint).
 * @module
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nameFromLockfilePath } from './lib/lockfile.mjs';
import { compareSemver, parseSemver } from './lib/semver.mjs';

/**
 * Default quarantine window. A week is long enough that a malicious release has
 * usually been reported and unpublished, and short enough that ordinary
 * upgrades are not held up for a sprint.
 */
const DEFAULT_QUARANTINE_DAYS = 7;

/**
 * Package-name prefix owned by this project. A name alone is NOT sufficient
 * for trust: any registry can serve a package under this prefix, so a name
 * match says nothing about who published it. Exemption requires the name AND
 * the serving registry to both be ours; see `resolveFirstPartyRegistries` and
 * `collectThirdPartyPackages`.
 */
const FIRST_PARTY_PREFIX = '@ezclassify/';

const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Registry consulted for an entry whose lockfile record carries no `resolved`
 * URL, which is every third-party entry when the lockfile was written with
 * `--package-lock-only`, and every first-party entry after `deps:relock`
 * normalizes its origin away.
 */
const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

/**
 * How long one packument request may take, and how many may be in flight.
 *
 * A required CI step must not hang on a registry that accepts a connection and
 * says nothing, and it must not walk a few hundred packages one round trip at
 * a time. The concurrency is modest on purpose: this is a polite read of a
 * public registry, not a load test.
 */
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * One bound over every advisory request of a run, so a source that accepts
 * connections and never answers cannot stall it. `EZCLASSIFY_DEPENDENCY_AGE_OVERALL_TIMEOUT_MS`
 * shortens it for tests.
 */
export const OVERALL_TIMEOUT_MS = resolveOverallTimeout();

function resolveOverallTimeout() {
    const raw = process.env['EZCLASSIFY_DEPENDENCY_AGE_OVERALL_TIMEOUT_MS'];
    if (raw === undefined || raw === '') return 15 * 60_000;
    const milliseconds = Number(raw);
    if (!Number.isInteger(milliseconds) || milliseconds <= 0) {
        throw new Error(
            `The overall time bound must be a positive number of milliseconds, got "${raw}".`,
        );
    }
    return milliseconds;
}
const MAX_CONCURRENT_REQUESTS = 8;
const MAX_ATTEMPTS = 3;

/** The OSV API, which answers which advisories affect one exact version. */
const DEFAULT_ADVISORY_API = 'https://api.osv.dev';

/** OSV's name for the npm ecosystem. */
const OSV_ECOSYSTEM = 'npm';

/** Pages of advisories read for one version before the answer is called malformed. */
const MAX_ADVISORY_PAGES = 10;

/**
 * Registry that mirrors this project's own packages when npm config does not
 * say otherwise (CI's `.npmrc` points `@ezclassify:registry` here). Included
 * unconditionally so the check still works before an environment has
 * configured the scope locally.
 */
const GITHUB_PACKAGES_REGISTRY = 'https://npm.pkg.github.com';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArguments(argv) {
    const options = {};
    for (const argument of argv) {
        const match =
            /^--(days|lockfile|registry|first-party-registry|base-ref|base-lockfile|advisory-api)=(.+)$/.exec(
                argument,
            );
        if (!match) {
            throw new Error(
                `Unrecognized argument "${argument}". Usage: check-dependency-age.mjs [--days=N] [--lockfile=PATH] [--registry=URL] [--first-party-registry=URL,URL] [--base-ref=REF] [--base-lockfile=PATH] [--advisory-api=URL]`,
            );
        }
        options[match[1]] = match[2];
    }
    return options;
}

export function resolveQuarantineDays(options) {
    const raw =
        options.days ??
        process.env['EZCLASSIFY_DEPENDENCY_AGE_DAYS'] ??
        String(DEFAULT_QUARANTINE_DAYS);
    const days = Number(raw);
    if (!Number.isFinite(days) || days < 0) {
        throw new Error(`Quarantine window must be a non-negative number of days, got "${raw}".`);
    }
    return days;
}

export function resolveLockfilePath(options) {
    const raw =
        options.lockfile ??
        process.env['EZCLASSIFY_DEPENDENCY_AGE_LOCKFILE'] ??
        resolve(repositoryRoot, 'package-lock.json');
    return resolve(raw);
}

export function resolveAdvisoryApi(options) {
    const raw =
        options['advisory-api'] ??
        process.env['EZCLASSIFY_DEPENDENCY_AGE_ADVISORY_API'] ??
        DEFAULT_ADVISORY_API;
    return raw.replace(/\/+$/, '');
}

/** The explicitly configured base ref, or undefined. */
function resolveBaseRef(options) {
    return (
        options['base-ref'] ||
        process.env['EZCLASSIFY_DEPENDENCY_AGE_BASE_REF'] ||
        process.env['BASE_SHA'] ||
        undefined
    );
}

export function resolveDefaultRegistry(options) {
    const raw =
        options.registry ?? process.env['EZCLASSIFY_DEPENDENCY_AGE_REGISTRY'] ?? DEFAULT_REGISTRY;
    return raw.replace(/\/+$/, '');
}

/**
 * Registries trusted to serve `@ezclassify/*`. An explicit override (flag or
 * env, what the tests use) replaces the lookup. Otherwise this asks npm what
 * `@ezclassify:registry` is actually configured to in the running
 * environment (Verdaccio locally, GH Packages in CI's token lane) and adds
 * the GH Packages origin as a fixed fallback.
 *
 * Public npm is a valid first-party origin when configured for the scope.
 * A matching name from a different resolved origin remains quarantined.
 */
export function resolveFirstPartyRegistries(options) {
    const raw =
        options['first-party-registry'] ??
        process.env['EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES'];
    const registries = new Set();
    if (raw) {
        for (const origin of raw.split(',')) {
            const trimmed = origin.trim().replace(/\/+$/, '');
            if (trimmed) registries.add(trimmed);
        }
    } else {
        const configured = readConfiguredFirstPartyRegistry();
        if (configured) registries.add(configured);
        registries.add(GITHUB_PACKAGES_REGISTRY);
    }
    return [...registries];
}

/**
 * The one recognized env var for naming a trusted first-party registry. Kept
 * as a constant so `assertNoStrayTrustEnvVars` and `resolveFirstPartyRegistries`
 * cannot drift apart on the name.
 */
const FIRST_PARTY_TRUST_ENV_VAR = 'EZCLASSIFY_DEPENDENCY_AGE_FIRST_PARTY_REGISTRIES';

/**
 * Refuses to run silently trusting nothing when the environment set a
 * differently-named variable meant to convey the same thing (a typo, a name
 * copied from another project, a stale CI secret). Without this, a misnamed
 * var is read as "unset" and this check silently falls back to npm config /
 * GH Packages, exempting nothing the operator intended to exempt. Worse, it
 * could exempt the wrong thing if the misnamed var happened to also be read
 * by some other tool. Fail loud instead of guessing.
 */
function assertNoStrayTrustEnvVars() {
    const stray = Object.keys(process.env).filter(
        (key) =>
            key.startsWith('EZCLASSIFY_') &&
            key.includes('FIRST_PARTY') &&
            key !== FIRST_PARTY_TRUST_ENV_VAR,
    );
    if (stray.length > 0) {
        throw new Error(
            `Unrecognized first-party trust env var(s): ${stray.join(', ')}. ` +
                `The only recognized name is ${FIRST_PARTY_TRUST_ENV_VAR}. Rename it, or this check would silently ignore your intent.`,
        );
    }
}

/**
 * Follow npm's scope registry, falling back to its general registry when the
 * scope has no override. A failed lookup leaves the known fallback origins.
 */
function readConfiguredFirstPartyRegistry() {
    try {
        for (const key of ['@ezclassify:registry', 'registry']) {
            const output = execFileSync('npm', ['config', 'get', key], {
                cwd: repositoryRoot,
                encoding: 'utf8',
            }).trim();
            if (output && output !== 'undefined' && output !== 'null')
                return output.replace(/\/+$/, '');
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Collect the registry packages a lockfile would install that are NOT
 * verifiably first-party.
 *
 * Skips the root entry, workspace packages and links, and git/file
 * dependencies (nothing to ask a registry about). Keyed by `name@version`,
 * registry origin and integrity, so a package pinned at two versions, or locked
 * twice with different bytes, is checked at each.
 *
 * `resolved` is only consulted for the registry origin, never as a filter: a
 * lockfile written with `--package-lock-only` omits `resolved` on most
 * entries, and skipping those would silently drop the majority of the tree
 * from the check.
 *
 * Exemption requires BOTH the name to carry the first-party prefix AND the
 * resolved registry to be one this project trusts. A package literally named
 * `@ezclassify/*` served from anywhere else is not exempt. That is exactly
 * the case this check exists to catch.
 */
export function collectThirdPartyPackages(lockfile, defaultRegistry, firstPartyRegistries) {
    const entries = new Map();
    const packages = lockfile.packages ?? {};
    // The fallback used for a name-prefixed-first-party entry with no
    // `resolved` (what `deps:relock --normalize` produces): assume it came
    // from the configured first-party registry. If none is known, use the
    // third-party default, which must still match the trusted origin list
    // before the entry can be exempted.
    const firstPartyFallbackRegistry = firstPartyRegistries[0] ?? defaultRegistry;
    for (const [path, entry] of Object.entries(packages)) {
        // The root entry, workspace packages (no `node_modules/` segment) and
        // links all describe local code.
        if (path === '' || entry.link === true) continue;
        if (!path.includes('node_modules/')) continue;
        if (typeof entry.version !== 'string') continue;
        const name = entry.name ?? nameFromLockfilePath(path);
        if (!name) continue;
        const isFirstPartyName = name.startsWith(FIRST_PARTY_PREFIX);
        const fallbackRegistry = isFirstPartyName ? firstPartyFallbackRegistry : defaultRegistry;
        const registry = registryOf(entry.resolved, fallbackRegistry);
        // A git, file, or link dependency has no registry to ask.
        if (registry === null) continue;
        const servedByFirstPartyRegistry = firstPartyRegistries.includes(registry);
        // Exemption requires BOTH the name and the resolved (or, for a
        // normalized first-party entry, the assumed) registry to be ours. A
        // package literally named @ezclassify/* served from anywhere else is
        // not exempt; a matching name alone proves nothing about its origin.
        if (isFirstPartyName && servedByFirstPartyRegistry) continue;
        // An artifact is its name, version, registry origin and integrity.
        entries.set(`${name}@${entry.version} ${registry} ${entry.integrity ?? ''}`, {
            name,
            version: entry.version,
            registry,
            integrity: entry.integrity,
        });
    }
    return [...entries.values()];
}

/**
 * Registry origin for a lockfile entry: the origin of its `resolved` tarball
 * when present, otherwise the configured default. Returns null for a non-http
 * source, which has no registry to query.
 */
function registryOf(resolved, defaultRegistry) {
    if (typeof resolved !== 'string') return defaultRegistry;
    let url;
    try {
        url = new URL(resolved);
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
}

/**
 * Fetch a package's publish times from its registry.
 *
 * Asks for the full packument: the abbreviated install document npm normally
 * uses omits per-version timestamps, which are the whole point here.
 */
async function fetchPublishTimes(registry, name) {
    const url = `${registry}/${name.replace('/', '%2f')}`;
    let lastTransportError;

    // A registry read is not the gate's subject: a connection reset on the way
    // to it should not fail a dependency that is perfectly old enough. A
    // refusal by the registry (any HTTP answer) is not retried, because
    // repeating it would say the same thing.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        let response;
        try {
            response = await fetch(url, {
                headers: { accept: 'application/json' },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        } catch (cause) {
            lastTransportError = cause;
            if (attempt < MAX_ATTEMPTS) continue;
            throw new Error(
                `Could not reach ${registry} to check the publish date of ${name} in ${MAX_ATTEMPTS} attempts: ${cause instanceof Error ? cause.message : String(cause)}`,
                { cause },
            );
        }
        if (!response.ok) {
            throw new Error(
                `${registry} answered ${response.status} for ${name}; cannot confirm its publish date.`,
            );
        }
        const document = await response.json();
        const times = document?.time;
        if (!times || typeof times !== 'object') {
            throw new Error(
                `${registry} returned no publish times for ${name}; cannot confirm the quarantine window.`,
            );
        }
        return times;
    }
    // Unreachable: the loop either returns or throws on its last attempt.
    throw lastTransportError;
}

/** One request to the advisory source, bounded by the per-request timeout. */
export async function advisoryRequest(url, what, body, deadline) {
    let response;
    try {
        response = await fetch(url, {
            ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
            headers: {
                accept: 'application/json',
                ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            signal: AbortSignal.any([
                AbortSignal.timeout(REQUEST_TIMEOUT_MS),
                ...(deadline === undefined ? [] : [deadline]),
            ]),
        });
    } catch (cause) {
        throw new Error(
            `could not reach ${url} for ${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
            { cause },
        );
    }
    if (!response.ok) throw new Error(`${url} answered ${response.status} for ${what}`);
    try {
        return await response.json();
    } catch {
        throw new Error(`${url} sent a malformed answer for ${what}`);
    }
}

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True for a withdrawn record; a `withdrawn` that is not a string is malformed. */
function isWithdrawn(record, malformed) {
    if (record.withdrawn === undefined) return false;
    if (typeof record.withdrawn !== 'string') {
        throw malformed(`${record.id} has a malformed withdrawn time`);
    }
    return true;
}

/** `affected`, when present, is a list of objects. */
function validateAffected(record, malformed) {
    if (
        record.affected !== undefined &&
        (!Array.isArray(record.affected) || !record.affected.every(isPlainObject))
    ) {
        throw malformed(`${record.id} has a malformed affected list`);
    }
}

/** One full record from `GET /v1/vulns/{id}`. */
async function fetchAdvisoryRecord(advisoryApi, id, deadline) {
    const record = await advisoryRequest(
        `${advisoryApi}/v1/vulns/${encodeURIComponent(id)}`,
        `advisory ${id}`,
        undefined,
        deadline,
    );
    if (!isPlainObject(record) || record.id !== id) {
        throw new Error(`${advisoryApi} sent a malformed record for advisory ${id}`);
    }
    return record;
}

/**
 * Read one OSV advisory list: the records OSV holds against one exact version,
 * withdrawn ones left out. The answer is validated as the documented envelope;
 * anything else (a wrong shape, a malformed continuation token, more pages than
 * `MAX_ADVISORY_PAGES`) throws, so a broken or partial source can never read as
 * "no advisories". A record with no `affected` list is replaced by its
 * `GET /v1/vulns/{id}` record when `complete` is set; that record needs the
 * requested id, an `affected` list and its own withdrawal status.
 */
async function fetchAdvisories(advisoryApi, name, version, complete, deadline) {
    const what = `advisories for ${name}@${version}`;
    const malformed = (detail) =>
        new Error(`${advisoryApi} sent a malformed answer for ${what}: ${detail}`);
    const records = [];
    let pageToken;
    for (let page = 0; page < MAX_ADVISORY_PAGES; page += 1) {
        const document = await advisoryRequest(
            `${advisoryApi}/v1/query`,
            what,
            {
                version,
                package: { name, ecosystem: OSV_ECOSYSTEM },
                ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
            deadline,
        );
        if (!isPlainObject(document)) throw malformed('the body is not an object');
        if (document.vulns !== undefined && !Array.isArray(document.vulns)) {
            throw malformed('vulns is not an array');
        }
        for (const vuln of document.vulns ?? []) {
            if (!isPlainObject(vuln) || typeof vuln.id !== 'string' || vuln.id === '') {
                throw malformed('an advisory has no string id');
            }
            records.push(vuln);
        }
        const token = document.next_page_token;
        if (token === undefined) {
            const active = [];
            for (const record of records) {
                if (isWithdrawn(record, malformed)) continue;
                validateAffected(record, malformed);
                if (record.affected !== undefined || !complete) {
                    active.push(record);
                    continue;
                }
                // The detailed record is validated as strictly as a query record
                // and its own withdrawal status decides.
                const detail = await fetchAdvisoryRecord(advisoryApi, record.id, deadline);
                if (detail.affected === undefined) {
                    throw malformed(`${record.id} has no affected list`);
                }
                validateAffected(detail, malformed);
                if (!isWithdrawn(detail, malformed)) active.push(detail);
            }
            return active;
        }
        if (typeof token !== 'string' || token === '') {
            throw malformed('next_page_token is not a non-empty string');
        }
        pageToken = token;
    }
    throw new Error(
        `${advisoryApi} sent more than ${MAX_ADVISORY_PAGES} pages for ${what}, so the list is incomplete`,
    );
}

/**
 * What one complete advisory record says about a replaced version and a
 * candidate that replaces it, for the package `name`.
 *
 * Only `affected` entries that name exactly this package and the npm ecosystem
 * count. Returns
 * - `{ kind: 'unproven' }` when the record cannot be settled: a matching entry
 *   has a SEMVER or ECOSYSTEM range this gate cannot evaluate, affects the
 *   candidate by range or `versions` list, or contains the replaced version
 *   without a `fixed` event that closes its own interval at or below the
 *   candidate;
 * - `{ kind: 'unrelated' }` when every matching entry evaluates and none
 *   contains the replaced version;
 * - `{ kind: 'fixed', fixed }` otherwise, `fixed` being the greatest closing
 *   `fixed` version of the intervals that contain the replaced version.
 *
 * A fix closing a different interval proves a different transition and is not
 * credited. A `versions` list can show the replaced version affected but gives
 * no fix. GIT ranges carry commit hashes and play no part.
 */
function judgeAdvisory(record, name, replacedText, candidateText) {
    const replaced = parseSemver(replacedText);
    const candidate = parseSemver(candidateText);
    let related = false;
    let closing = null;
    for (const affected of record.affected ?? []) {
        const pkg = affected.package;
        if (!isPlainObject(pkg) || pkg.name !== name || pkg.ecosystem !== OSV_ECOSYSTEM) continue;
        if (affected.versions !== undefined && !Array.isArray(affected.versions)) {
            return { kind: 'unproven' };
        }
        if (affected.ranges !== undefined && !Array.isArray(affected.ranges)) {
            return { kind: 'unproven' };
        }
        // `versions` entries are compared as semantic versions, so build
        // metadata does not distinguish them; a value that is not semver cannot
        // be compared and leaves the advisory unresolved.
        const listed = [];
        for (const text of affected.versions ?? []) {
            const version = parseSemver(text);
            if (version === null) return { kind: 'unproven' };
            listed.push(version);
        }
        const isListed = (version) => listed.some((item) => compareSemver(item, version) === 0);
        if (isListed(candidate)) return { kind: 'unproven' };
        let contains = isListed(replaced);
        let fixedFromRange = true;
        let intervals = false;
        let evaluated = false;
        for (const range of affected.ranges ?? []) {
            if (!isPlainObject(range)) return { kind: 'unproven' };
            if (range.type !== 'SEMVER' && range.type !== 'ECOSYSTEM') continue;
            evaluated = true;
            const events = parseRangeEvents(range.events);
            if (events === null) return { kind: 'unproven' };
            if (affectedByEvents(events, candidate)) return { kind: 'unproven' };
            if (!affectedByEvents(events, replaced)) continue;
            contains = true;
            intervals = true;
            const end = intervalEnd(events, replaced);
            if (end === null || end.kind !== 'fixed' || compareEvent(end.version, candidate) > 0) {
                fixedFromRange = false;
            } else if (closing === null || compareEvent(end.version, closing.version) > 0) {
                closing = end;
            }
        }
        // An entry for this package with no range this gate can evaluate (GIT
        // only) is settled by its `versions` list, or is unresolved without one.
        if (!evaluated && affected.versions === undefined) return { kind: 'unproven' };
        if (!contains) continue;
        related = true;
        // A version list alone, or an interval that is open or closes late, is no fix.
        if (!intervals || !fixedFromRange) return { kind: 'unproven' };
    }
    if (!related) return { kind: 'unrelated' };
    return { kind: 'fixed', fixed: closing.text };
}

function orderEvents(events) {
    return [...events].sort(
        (a, b) => compareEvent(a.version, b.version) || (a.kind === 'fixed') - (b.kind === 'fixed'),
    );
}

/**
 * The event that closes the interval of `events` containing `version`: the
 * first event past it in OSV's order. Null when nothing follows.
 */
function intervalEnd(events, version) {
    return orderEvents(events).find((event) => compareEvent(event.version, version) > 0) ?? null;
}

/**
 * Events of a SEMVER or ECOSYSTEM range as `{ kind, version, text }`, `version`
 * being the string "ZERO" for `introduced: "0"`, or null when the range gives no
 * usable evidence (not a list of single-key `introduced` and `fixed` events,
 * `last_affected`, `limit`, a version that is not semver, or no `introduced`).
 */
function parseRangeEvents(events) {
    if (!Array.isArray(events)) return null;
    const parsed = [];
    for (const event of events) {
        if (!isPlainObject(event)) return null;
        const keys = Object.keys(event);
        if (keys.length !== 1 || (keys[0] !== 'introduced' && keys[0] !== 'fixed')) return null;
        const kind = keys[0];
        const text = event[kind];
        if (kind === 'introduced' && text === '0') {
            parsed.push({ kind, version: 'ZERO', text });
            continue;
        }
        const version = parseSemver(text);
        if (version === null) return null;
        parsed.push({ kind, version, text });
    }
    return parsed.some((event) => event.kind === 'introduced') ? parsed : null;
}

function compareEvent(a, b) {
    if (a === 'ZERO' || b === 'ZERO') return (a === 'ZERO' ? 0 : 1) - (b === 'ZERO' ? 0 : 1);
    return compareSemver(a, b);
}

/** OSV's range evaluation: affected from an `introduced`, clear from a `fixed`. */
function affectedByEvents(events, version) {
    let affected = false;
    for (const event of orderEvents(events)) {
        if (compareEvent(event.version, version) > 0) break;
        affected = event.kind === 'introduced';
    }
    return affected;
}

/** One git command in `directory`; throws when git fails. */
function git(directory, ...args) {
    return execFileSync('git', ['-C', directory, ...args], {
        encoding: 'utf8',
        timeout: REQUEST_TIMEOUT_MS,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
    });
}

/** A full commit id: 40 hex digits (SHA-1) or 64 (SHA-256), not all zeros. */
function isCommitId(value) {
    return (
        typeof value === 'string' &&
        /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) &&
        !/^0+$/.test(value)
    );
}

/**
 * The immutable base commit named by the CI event file (`GITHUB_EVENT_PATH`):
 * `pull_request.base.sha` for a pull request, `before` for a push. Null when
 * there is no usable event.
 */
function eventBaseSha() {
    const eventPath = process.env['GITHUB_EVENT_PATH'];
    if (!eventPath) return null;
    try {
        const event = JSON.parse(readFileSync(eventPath, 'utf8'));
        // A pull request event's `before` is the previous head of the pull
        // request, not its base, so it is read only for a push.
        const sha = isPlainObject(event?.pull_request)
            ? event.pull_request.base?.sha
            : event?.before;
        return isCommitId(sha) ? sha : null;
    } catch {
        return null;
    }
}

/**
 * Make sure `sha` is readable in the checkout of `directory`, fetching that
 * exact commit from `origin` when it is not. Never follows a branch tip.
 */
function ensureCommit(directory, sha) {
    const has = () => {
        try {
            git(directory, 'cat-file', '-e', `${sha}^{commit}`);
            return true;
        } catch {
            return false;
        }
    };
    if (has()) return true;
    try {
        git(directory, 'fetch', '--no-tags', '--depth=1', 'origin', sha);
    } catch {
        return false;
    }
    return has();
}

/** A base lockfile named on disk, parsed, or null with the reason reported. */
function readBaseLockfileFile(path) {
    try {
        return JSON.parse(readFileSync(resolve(path), 'utf8'));
    } catch {
        console.error(
            `Dependency quarantine: the base lockfile ${path} could not be read, so nothing is admitted early.`,
        );
        return null;
    }
}

/**
 * The lockfile as it was on the base, parsed, or null. An explicit ref is read
 * at its merge base with HEAD; an event commit is read as exactly that commit.
 */
function readBaseLockfile(lockfilePath, base) {
    if (base === null) return null;
    try {
        const directory = dirname(lockfilePath);
        let commit = base.ref;
        if (base.exact) {
            if (!ensureCommit(directory, commit)) return null;
        } else {
            commit = git(directory, 'merge-base', 'HEAD', commit).trim();
        }
        return JSON.parse(git(directory, 'show', `${commit}:./${basename(lockfilePath)}`));
    } catch {
        return null;
    }
}

/**
 * What a lockfile locks, as `name -> Map(version -> [{ id, registry }])`. Each
 * record is one artifact: `id` is the integrity the lockfile records and
 * `registry` the origin it comes from, and one version can hold several.
 */
export function lockVersions(lockfile, defaultRegistry, firstPartyRegistries) {
    const versions = new Map();
    for (const entry of collectThirdPartyPackages(
        lockfile,
        defaultRegistry,
        firstPartyRegistries,
    )) {
        if (!versions.has(entry.name)) versions.set(entry.name, new Map());
        const byVersion = versions.get(entry.name);
        if (!byVersion.has(entry.version)) byVersion.set(entry.version, []);
        byVersion.get(entry.version).push({ id: entry.integrity, registry: entry.registry });
    }
    return versions;
}

/** True when `records` holds the artifact `{ id, registry }`. */
function holdsArtifact(records, artifact) {
    return (records ?? []).some(
        (record) => record.id === artifact.id && record.registry === artifact.registry,
    );
}

/**
 * Decide whether an artifact inside the window may enter early, judged inside
 * this lockfile and its own base on the artifact's full identity. Returns
 * `{ unchanged: true }` when the base holds that same artifact, `{ replaced,
 * fixes }` (advisory id to the fixed version that closes the replaced version's
 * interval and covers the candidate) when it is a security fix, `null` when it
 * is neither, and `{ reason }` when the advisory source could not say.
 */
export async function judgeYoungEntry(
    entry,
    current,
    base,
    advisoryApi,
    publicOrigin,
    baseJudged = true,
    deadline = undefined,
) {
    const artifact = { id: entry.integrity, registry: entry.registry };
    if (!artifact.id || base === null) return null;
    if (baseJudged && holdsArtifact(base.get(entry.name)?.get(entry.version), artifact))
        return { unchanged: true };
    // Advisories are credited only for the registry OSV describes, decided
    // before OSV is asked.
    if (artifact.registry !== publicOrigin) return null;
    if (parseSemver(entry.version) === null) return null;
    const replaced = [];
    for (const [version, records] of base.get(entry.name) ?? []) {
        for (const record of records) {
            if (record.registry !== artifact.registry || version === entry.version) continue;
            if (holdsArtifact(current.get(entry.name)?.get(version), record)) continue;
            if (!replaced.includes(version)) replaced.push(version);
        }
    }
    if (replaced.length === 0 || replaced.some((version) => parseSemver(version) === null)) {
        return null;
    }
    try {
        const fixes = new Map();
        for (const version of replaced) {
            for (const record of await fetchAdvisories(
                advisoryApi,
                entry.name,
                version,
                true,
                deadline,
            )) {
                const verdict = judgeAdvisory(record, entry.name, version, entry.version);
                if (verdict.kind === 'unrelated') continue;
                if (verdict.kind === 'unproven') return null;
                fixes.set(record.id, verdict.fixed);
            }
        }
        if (fixes.size === 0) return null;
        if (
            (await fetchAdvisories(advisoryApi, entry.name, entry.version, false, deadline))
                .length > 0
        ) {
            return null;
        }
        return { replaced, fixes };
    } catch (cause) {
        return {
            reason: `the advisory source could not confirm a security fix for ${entry.name}@${entry.version}: ${deadline?.aborted ? `the run passed its ${OVERALL_TIMEOUT_MS} ms time bound` : cause instanceof Error ? cause.message : String(cause)}`,
        };
    }
}

/**
 * Run one task per item with at most `limit` in flight, preserving the input
 * order in the result.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<R>} task
 * @returns {Promise<R[]>}
 */
async function mapWithConcurrency(items, limit, task) {
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next;
            next += 1;
            results[index] = await task(items[index]);
        }
    });
    await Promise.all(workers);
    return results;
}

async function main() {
    assertNoStrayTrustEnvVars();
    const options = parseArguments(process.argv.slice(2));
    const quarantineDays = resolveQuarantineDays(options);
    const lockfilePath = resolveLockfilePath(options);

    const defaultRegistry = resolveDefaultRegistry(options);
    const advisoryApi = resolveAdvisoryApi(options);
    const configuredBaseRef = resolveBaseRef(options);
    const firstPartyRegistries = resolveFirstPartyRegistries(options);

    const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'));
    const packages = collectThirdPartyPackages(lockfile, defaultRegistry, firstPartyRegistries);

    if (quarantineDays === 0) {
        console.log('Dependency quarantine window is 0 days; nothing to check.');
        return;
    }

    const cutoff = Date.now() - quarantineDays * MILLISECONDS_PER_DAY;
    const violations = [];
    const unknown = [];
    const young = [];
    let securityFixes = 0;
    let alreadyLocked = 0;

    // One packument per registry+name, however many lockfile entries share it.
    // A plain space or comma would be ambiguous against real registry URLs and
    // package names; this separator cannot appear in either.
    const cacheKey = (entry) => `${entry.registry}::${entry.name}`;
    const wanted = [...new Map(packages.map((entry) => [cacheKey(entry), entry])).values()];

    // One unreachable package must not discard every violation already found:
    // each fetch resolves to its times or to the reason it has none, and the
    // reporting below runs over the whole set either way.
    const fetched = await mapWithConcurrency(wanted, MAX_CONCURRENT_REQUESTS, async (entry) => {
        try {
            return {
                key: cacheKey(entry),
                times: await fetchPublishTimes(entry.registry, entry.name),
            };
        } catch (error) {
            return {
                key: cacheKey(entry),
                reason: error instanceof Error ? error.message : String(error),
            };
        }
    });
    const timesByPackage = new Map(fetched.map((result) => [result.key, result]));

    for (const entry of packages) {
        const result = timesByPackage.get(cacheKey(entry));
        if (result.reason !== undefined) {
            unknown.push({ ...entry, reason: result.reason });
            continue;
        }
        const published = result.times[entry.version];
        if (typeof published !== 'string') {
            unknown.push({
                ...entry,
                reason: `${entry.registry} reports no publish date for ${entry.name}@${entry.version}.`,
            });
            continue;
        }
        const publishedAt = Date.parse(published);
        if (Number.isNaN(publishedAt)) {
            unknown.push({
                ...entry,
                reason: `${entry.registry} reports an unparseable publish date for ${entry.name}@${entry.version}.`,
            });
            continue;
        }
        if (publishedAt > cutoff) {
            young.push({ ...entry, published });
        }
    }

    if (young.length > 0) {
        const current = lockVersions(lockfile, defaultRegistry, firstPartyRegistries);
        const baseLockfile =
            options['base-lockfile'] || process.env['EZCLASSIFY_DEPENDENCY_AGE_BASE_LOCKFILE'];
        let base = null;
        if (baseLockfile) {
            base = { file: baseLockfile };
        } else if (configuredBaseRef !== undefined) {
            base = { ref: configuredBaseRef, exact: false };
        } else {
            const sha = eventBaseSha();
            if (sha !== null && ensureCommit(dirname(lockfilePath), sha)) {
                base = { ref: sha, exact: true };
            } else {
                console.log(
                    'Dependency quarantine: no readable base commit, so nothing inside the window is admitted early.',
                );
            }
        }
        const baseLock =
            base?.file === undefined
                ? readBaseLockfile(lockfilePath, base)
                : readBaseLockfileFile(base.file);
        const baseVersionsMap =
            baseLock === null
                ? null
                : lockVersions(baseLock, defaultRegistry, firstPartyRegistries);
        const deadline = AbortSignal.timeout(OVERALL_TIMEOUT_MS);
        for (const entry of young) {
            const verdict = await judgeYoungEntry(
                entry,
                current,
                baseVersionsMap,
                advisoryApi,
                new URL(defaultRegistry).origin,
                base?.file === undefined,
                deadline,
            );
            if (verdict === null) {
                violations.push(entry);
            } else if (verdict.reason !== undefined) {
                unknown.push({ ...entry, reason: verdict.reason });
            } else if (verdict.unchanged) {
                alreadyLocked += 1;
            } else {
                securityFixes += 1;
                console.log(
                    `Dependency quarantine security fix: ${entry.name}@${entry.version} replaces ${verdict.replaced.join(', ')}; ` +
                        `${[...verdict.fixes].map(([id, fixed]) => `${id} fixed in ${fixed}`).join(', ')}.`,
                );
            }
        }
    }

    if (unknown.length > 0) {
        for (const entry of unknown) {
            console.error(`Dependency quarantine: ${entry.reason}`);
        }
        process.exitCode = 1;
    }

    if (violations.length > 0) {
        console.error(
            `Dependency quarantine: ${violations.length} third-party package(s) were published less than ${quarantineDays} day(s) ago.`,
        );
        for (const violation of violations) {
            console.error(
                `  ${violation.name}@${violation.version} published ${violation.published}`,
            );
        }
        console.error('Wait out the window, or pin an older version, before taking these in.');
        process.exitCode = 1;
    }

    if (process.exitCode) return;

    const verdict =
        securityFixes > 0 || alreadyLocked > 0
            ? `${securityFixes} security fix(es) and ${alreadyLocked} package(s) already locked unchanged on the base are admitted; every other one is older than ${quarantineDays} day(s)`
            : `all are older than ${quarantineDays} day(s)`;
    console.log(
        `Dependency quarantine passed: ${packages.length} third-party package(s), ${verdict}.`,
    );
}

// Run only as a script; `select-security-fixes.mjs` imports the judgment.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
