const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { connect } = require('node:net');
const {openTrial,summarize,percentile,resourceDelta} = require('./loopback-metrics.cjs');

function local(port) {
	return connect({host:'127.0.0.1',port});
}
test('active and silent connections are separate, with exact directional bytes', {timeout:2500}, async()=>{
	const trial=await openTrial(s=>s.once('data',()=>s.end('reply')));
	const silent=local(trial.port), good=local(trial.port);
	await Promise.all([once(silent,'connect'),once(good,'connect')]);
	const reply=once(good,'data');
	const closed=Promise.all([once(silent,'close'),once(good,'close')]);
	good.write('AB');
	assert.equal((await reply)[0].toString(),'reply');
	silent.end();
	await closed;
	const stats=await trial.finish();
	assert.equal(stats.connections,2);
	assert.equal(stats.silent,1);
	assert.equal(stats.closed,2);
	assert.equal(stats.forcedCloses,0);
	assert.equal(stats.toTarget,2);
	assert.equal(stats.fromTarget,5);
	assert.equal(stats.lifetimesMs.length,1);
	assert.equal(summarize([stats],2,5).downUpRatio,2.5);
});
test('stalled connection is released and reported', {timeout:2500}, async()=>{
	const trial=await openTrial(()=>{});
	const stalled=local(trial.port);
	await once(stalled,'connect');
	const stats=await trial.finish(20);
	stalled.destroy();
	assert.equal(stats.closed,1);
	assert.equal(stats.forcedCloses,1);
});
test('broken local stream counted, following trial starts clean', {timeout:2500},async()=>{
	const bad=await openTrial(s=>s.destroy(Error('synthetic failure')));
	const peer=local(bad.port);
	peer.on('error',()=>{});
	await new Promise(resolve=>peer.once('close',resolve));
	const stats=await bad.finish();
	assert.equal(stats.socketErrors,1);
	const clean=await openTrial(()=>{});
	const fresh=await clean.finish();
	assert.equal(fresh.connections,0);
	assert.equal(fresh.socketErrors,0);
});
test('failed samples excluded from payload totals, flagged mismatches and missing metrics',()=>{
	const row={connections:1,closed:1,silent:0,peakOpen:1,forcedCloses:0,socketErrors:0,toTarget:2,fromTarget:6,lifetimesMs:[7]};
	const report=summarize([row,{...row,error:'timeout'}],2,5);
	assert.equal(report.passed,1);
	assert.equal(report.failed,1);
	assert.equal(report.connections,2);
	assert.equal(report.successfulUpBytes,2);
	assert.equal(report.successfulDownBytes,6);
	assert.equal(report.byteMismatches,1);
	assert.equal(percentile([null,Infinity]),null);
	assert.equal(percentile([null,1,3,5]),3);
	assert.equal(resourceDelta(null,null,2),null);
	assert.equal(resourceDelta({start:1},{start:2},1),null);
	assert.deepEqual(resourceDelta({cpu:18,start:1,rss:1048576},{cpu:36,start:1,rss:2097152},3),
		{cpuMsPerAttempt:6,rssBeginMiB:1,rssEndMiB:2});
});
