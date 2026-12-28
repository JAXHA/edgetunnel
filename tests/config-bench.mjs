// Run with a local checkout containing the earlier revision. No real KV or HTTP.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const ref = '2ee36cc';
const versions = [
	execFileSync('git', ['show', ref + ':_worker.js'], {encoding:'utf8',maxBuffer:8_000_000}),
	readFileSync(new URL('../_worker.js', import.meta.url),'utf8')
].map(src => new Function('crypto','fetch',src.replace('export default {','const worker = {') + '\nreturn 读取config_JSON;')(
	{subtle:{digest:async (alg, data)=>Uint8Array.from(createHash(alg).update(data).digest()).buffer}},
	async()=>{throw Error('Offline')}
));
async function sample(readConfig, mode) {
	let reads=0, writes=0;
	const values = new Map();
	if (mode !== 'empty') for (const k of ['config.json','cf.json','tg.json']) values.set(k,'{}');
	const KV = {
		async get(key) {reads++; await delay(5);return values.get(key) ?? null},
		async put(key,v) {writes++;await delay(5);values.set(key,v)}
	};
	const load=async()=>{
		const doc=await readConfig({KV},'edge.test','01234567-89ab-4cde-8012-3456789abcde');
		assert.equal(doc.HOST,'edge.test');
	};
	if (mode==='hot') {await load();reads=writes=0}
	const start=performance.now();
	if (mode==='hot') {for(let i=0;i<100;i++) await load()}
	else await Promise.all(Array.from({length:mode==='cold'?1:16},load));
	return {ms:(performance.now()-start)/(mode==='hot'?100:1),reads,writes};
}
for (const mode of ['cold','hot','empty']) {
	const results=[[],[]];
	for(let k=0;k<10;k++) for(const index of k%2?[1,0]:[0,1]){
		const item=await sample(versions[index],mode);
		if(k)results[index].push(item);
	}
	console.log(mode, results.map(items=>items.sort((a,b)=>a.ms-b.ms)[4]));
}
