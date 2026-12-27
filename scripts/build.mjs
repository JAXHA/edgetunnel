import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const root = new URL('../', import.meta.url);
const source = readFileSync(new URL('_worker.js', root), 'utf8');
// Remove only the known, standalone trailing block comment. Never discard later code.
const marker = /\n\/\*\r?\n\r?\nGenesis\r?\nבראשית\r?\nTanach with Nikkud\r?\n/;
const start = source.search(marker);
const end = start < 0 ? -1 : source.indexOf('*/', start);
if (start < 0 || end < 0 || source.slice(end + 2).trim() || !source.slice(0, start).trimEnd().endsWith('})();')) {
	throw new Error('Unexpected Worker suffix. Review the source before building.');
}
const code = source.slice(0, start + 1);
mkdirSync(new URL('dist/', root), { recursive: true });
writeFileSync(new URL('dist/_worker.js', root), code);
for (const [name, data] of [['source', source], ['dist', code]]) {
	console.log(name, Buffer.byteLength(data), 'bytes, gzip', gzipSync(data).length, 'bytes');
}
