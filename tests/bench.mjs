import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8')
	.replace("import { connect as cloudflareConnect } from 'cloudflare:sockets';", '');
const parser = new Function(src.replace('export default {', 'const worker = {') + '\nreturn 创建长度帧解析器;')();
// Baseline from 40145e1. Measure only framing, without sockets or protobuf parsing.
function legacy(chunks) {
	let pending = new Uint8Array(0), count = 0;
	for (const chunk of chunks) {
		const merged = new Uint8Array(pending.length + chunk.length);
		merged.set(pending);
		merged.set(chunk, pending.length);
		pending = merged;
		while (pending.length >= 5) {
			const size = 5 + ((pending[1] << 24) | (pending[2] << 16) | (pending[3] << 8) | pending[4]);
			if (pending.length < size) break;
			count += pending.subarray(5, size).length;
			pending = pending.slice(size);
		}
	}
	return count;
}
function current(chunks) {
	const parse = parser(true);
	let count = 0;
	for (const chunk of chunks) for (const frame of parse(chunk)) count += frame.length;
	return count;
}
for (const [size, batch, split, loops] of [[512, 128, 0, 40], [32768, 1, 512, 100], [16384, 1, 0, 1000]]) {
	const input = new Uint8Array((size + 5) * batch);
	for (let i = 0; i < batch; ++i) new DataView(input.buffer).setUint32(i * (size + 5) + 1, size);
	const chunks = split ? Array.from({length: Math.ceil(input.length / split)}, (_, i) => input.subarray(i*split, (i+1)*split)) : [input];
	const measure = fn => {
		const start = performance.now();
		let total = 0;
		for (let i = 0; i < loops; ++i) total += fn(chunks);
		assert.equal(total, size * batch * loops);
		return (performance.now() - start) * 1000 / loops;
	};
	const oldTimes = [], newTimes = [];
	for (let i = 0; i < 11; ++i) {
		oldTimes.push(measure(legacy));
		newTimes.push(measure(current));
	}
	const median = a => a.sort((x,y) => x-y)[5].toFixed(2);
	console.log({ size, batch, split, before_us: median(oldTimes), after_us: median(newTimes) });
}
