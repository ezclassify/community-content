/**
 * The example markings this repository's documents show a reader.
 *
 * A README, a guide page or a definition that shows a marking invites the reader
 * to paste it into a test box, so each one has to be valid. This module finds
 * them; the behavior lane asks the runtime about each.
 *
 * An example is recognized by the text its scheme opens every marking with, so
 * only a scheme that has such an opening is read. A fragment of a marking, such
 * as one metric on its own, is not an example. An invalid marking belongs in a
 * test suite, which states what is wrong with it.
 * @module
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Where documents a reader sees live, from the repository root. */
const SOURCES = ['README.md', 'docs', 'schemes', 'scheme-folder'];

/** Directories that hold no prose for a reader. Suites state their own verdicts. */
const SKIPPED = new Set(['api', 'source', 'tests', 'test-suites']);

/** The `default` view of an authored concept. */
const defaultView = (concept) =>
    typeof concept.views === 'string' ? concept.views : (concept.views?.default ?? '');

/** The text every string in a list starts with. */
function sharedStart(texts) {
    let shared = texts[0] ?? '';
    for (const text of texts) while (!text.startsWith(shared)) shared = shared.slice(0, -1);
    return shared;
}

/**
 * The texts a scheme's markings open with: each prefix its formats write, or the
 * label every concept's default view starts with, such as `NAME:`.
 *
 * @param {Record<string, any>} scheme The body under `scheme:`.
 * @returns {string[]} Empty when nothing sets this scheme's markings apart in prose.
 */
export function openings(scheme) {
    const prefixes = (scheme.render?.formats ?? [])
        .map((format) => format.prefix)
        .filter((prefix) => typeof prefix === 'string' && /\w\W$/.test(prefix));
    if (prefixes.length > 0) return [...new Set(prefixes)];
    const shared = sharedStart((scheme.data?.concepts ?? []).map(defaultView));
    return /^\w+:$/.test(shared) ? [shared] : [];
}

/** Every Markdown and YAML file below `target`, in a stable order. */
function documentsBelow(target) {
    if (!fs.existsSync(target)) return [];
    if (fs.statSync(target).isFile()) return [target];
    return fs
        .readdirSync(target, { withFileTypes: true })
        .filter((entry) => !(entry.isDirectory() && SKIPPED.has(entry.name)))
        .sort((a, b) => a.name.localeCompare(b.name))
        .flatMap((entry) => {
            const child = path.join(target, entry.name);
            if (entry.isDirectory()) return documentsBelow(child);
            return /\.(md|ya?ml)$/.test(entry.name) ? [child] : [];
        });
}

/**
 * Find every example marking, once per scheme and spelling, with the first place
 * that shows it.
 *
 * @param {string} root Repository root.
 * @param {Map<string, {document: Record<string, any>}>} schemes Schemes keyed by `id@version`.
 * @returns {Array<{scheme: string, marking: string, file: string, line: number}>}
 */
export function readExamples(root, schemes) {
    const patterns = [...schemes].flatMap(([scheme, { document }]) =>
        openings(document).map((opening) => ({
            scheme,
            pattern: new RegExp(
                `(?<!\\w)${opening.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s"'\`<>()|,;]+`,
                'gi',
            ),
        })),
    );
    const found = new Map();
    for (const file of SOURCES.flatMap((source) => documentsBelow(path.join(root, source)))) {
        fs.readFileSync(file, 'utf-8')
            .split('\n')
            .forEach((text, index) => {
                for (const { scheme, pattern } of patterns)
                    for (const [match] of text.matchAll(pattern)) {
                        const marking = match.replace(/[.:]+$/, '');
                        const key = `${scheme} ${marking}`;
                        if (!found.has(key))
                            found.set(key, {
                                scheme,
                                marking,
                                file: path.relative(root, file),
                                line: index + 1,
                            });
                    }
            });
    }
    return [...found.values()];
}
