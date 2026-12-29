/**
 * A stand-in for the authoring runtime's four routes, for the lane's own specs.
 *
 * It answers like the real runtime: a health probe, the draft door, the suite
 * run and the validation of one marking. Every request is appended to the file `FAKE_LOG` names. It prints
 * the JSON `listening` event the staged runtime prints; `FAKE_SPLIT_LISTENING=1`
 * writes that line in two pieces, broken inside the address, and
 * `FAKE_DECOY_LISTENING=1` first prints a JSON line of another event whose
 * message also reads `listening on`. `FAKE_CRASH` makes it print that text to
 * stderr in two pieces, broken inside the first multi-byte character, and exit
 * 3 without listening. A suite named by
 * `FAKE_FAIL` reports one failed case; `FAKE_REFUSE_DRAFTS=1` answers every
 * draft with the 422 an uncomposable draft gets. The marking `FAKE_INVALID`
 * names is answered as invalid.
 */
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const body = text ? JSON.parse(text) : null;
        appendFileSync(
            process.env.FAKE_LOG,
            `${JSON.stringify({ method: request.method, url: request.url, session: request.headers['x-ezclassify-session'], body })}\n`,
        );
        const send = (status, value) => {
            response.writeHead(status, { 'content-type': 'application/json' });
            response.end(JSON.stringify(value));
        };
        if (request.url === '/v1/health')
            return send(200, { status: 'ok', engineVersion: '9.9.9-fake' });
        if (request.url === '/v1/sandbox/ctx') {
            if (process.env.FAKE_REFUSE_DRAFTS) return send(422, { message: 'does not compose' });
            return send(200, { contextId: `sbx-${text.length}` });
        }
        if (request.url === '/v1/authoring/suites/run') {
            const failed =
                process.env.FAKE_FAIL && body.suite.includes(`id: ${process.env.FAKE_FAIL}\n`);
            return send(200, {
                totals: { passed: 2, failed: failed ? 1 : 0, errored: 0, notEvaluated: 0 },
            });
        }
        if (/^\/v1\/ctx\/[^/]+\/0\.0\.0\/scheme\/validate$/.test(request.url)) {
            const valid = body.marking !== process.env.FAKE_INVALID;
            const errors = valid ? [] : [{ message: 'That value is not allowed here.' }];
            return send(200, { result: { valid, errors } });
        }
        return send(404, { error: 'not_found' });
    });
});

/** Print `FAKE_CRASH` to stderr in two pieces, cut inside its first multi-byte character, then exit 3. */
function crash() {
    const bytes = Buffer.from(process.env.FAKE_CRASH, 'utf8');
    const wide = bytes.findIndex((byte) => byte >= 0x80);
    const cut = wide < 0 ? bytes.length >> 1 : wide + 1;
    process.exitCode = 3;
    process.stderr.write(bytes.subarray(0, cut), () =>
        setTimeout(() => process.stderr.write(bytes.subarray(cut)), 100),
    );
}

if (process.env.FAKE_CRASH !== undefined) crash();
else
    server.listen(0, '127.0.0.1', () => {
        const address = `127.0.0.1:${server.address().port}`;
        if (process.env.FAKE_DECOY_LISTENING)
            process.stdout.write(
                `${JSON.stringify({ level: 'info', event: 'metrics', message: 'listening on 127.0.0.1:1 for metrics' })}\n`,
            );
        const line = `${JSON.stringify({
            level: 'info',
            event: 'listening',
            message: `listening on ${address}`,
            address,
        })}\n`;
        if (!process.env.FAKE_SPLIT_LISTENING) return process.stdout.write(line);
        // Break after the address's host so the first piece alone holds a
        // `listening on` text whose next word runs into the JSON that follows it.
        const cut = line.lastIndexOf('127.0.0.1:') + '127.0.0.1:'.length;
        process.stdout.write(line.slice(0, cut), () =>
            setTimeout(() => process.stdout.write(line.slice(cut)), 100),
        );
    });
process.on('SIGTERM', () => server.close(() => process.exit(0)));
