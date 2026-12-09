#!/usr/bin/env node
/**
 * Write `dist/SHA256SUMS`, the SHA-256 of every definition file in the scheme
 * folder, in the format `sha256sum -c` reads.
 *
 * Community content is plain YAML and carries no signature. A runtime that
 * loads these files from its content folder records each document's digest in
 * its `content.loaded` audit event; this list, published with the release,
 * is what an operator compares those digests with. Paths are relative to the
 * scheme folder, so `cd scheme-folder && sha256sum -c ../SHA256SUMS` checks a
 * local copy.
 *
 * The list covers the five definition directories only. The folder manifest
 * and the behavior suites are not documents a runtime loads.
 * @module
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FOLDER, REPO_ROOT, TYPE_DIRS, listTypeDirFiles } from './lib/scheme-folder.mjs';

/**
 * The checksum list for a scheme folder.
 *
 * @param {string} folder Scheme-folder root.
 * @returns {string} One `<hex>  <path>` line per definition file, sorted by path, newline-terminated.
 */
export function sha256Sums(folder) {
    const lines = [];
    for (const { dir } of TYPE_DIRS) {
        for (const file of listTypeDirFiles(folder, dir)) {
            const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
            lines.push(`${digest}  ${dir}/${path.basename(file)}`);
        }
    }
    lines.sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : 1));
    return `${lines.join('\n')}\n`;
}

if (path.resolve(process.argv[1] ?? '') === path.resolve(new URL(import.meta.url).pathname)) {
    const output = path.join(REPO_ROOT, 'dist', 'SHA256SUMS');
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const text = sha256Sums(FOLDER);
    fs.writeFileSync(output, text);
    console.log(`[sha256sums] listed ${text.trimEnd().split('\n').length} documents`);
}
