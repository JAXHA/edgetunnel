import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { parse } = createRequire(import.meta.url)('yaml');
const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8');
const id = '01234567-89ab-4cde-8012-3456789abcde';
const load = new Function('fetch', 'crypto', src.replace('export default {', 'const worker = {') +
	'\nreturn {worker, MD5MD5, 创建长度帧解析器, forwardataudp, 转发木马UDP数据, DNS长度帧, 读取KV短缓存, 失效KV短缓存, 读取限制响应字节, isSpeedTestSite, forwardataTCP, 请求优选API, 获取传输协议配置, 读取config_JSON, 缓存用量};');
const runtime = (fetch = async () => {throw Error('offline')}) => load(fetch, {
	subtle: {digest: async (alg, data) => Uint8Array.from(createHash(alg).update(data).digest()).buffer}
});
const w = runtime();
test('16 concurrent first reads are read-only, coalesced and independently mutable',async()=>{
	const reads=[], writes=[];
	const KV={get(k){reads.push(k);return null},put(k){writes.push(k)}};
	const read=()=>w.读取config_JSON({KV},'edge.test',id);
	const results=await Promise.all(Array.from({length:16},read));
	assert.deepEqual(reads.sort(),['cf.json','config.json','tg.json']);
	assert.deepEqual(writes,[]);
	results[0].TG.启用=true;
	assert.equal(results[1].TG.启用,false);
	const reset=await w.读取config_JSON({KV},'edge.test',id,'UA',true);
	assert.deepEqual(writes,['config.json']);
	assert.equal((await read()).TIME,reset.TIME);
	assert.equal(reads.length,3);
});
test('a failed reset leaves the prior configuration intact',async()=>{
	const KV={get:k=>k==='config.json'?JSON.stringify({PATH:'/saved'}):null,put(){throw Error('write failure')}};
	assert.equal((await w.读取config_JSON({KV},'edge.test',id)).PATH,'/saved');
	await assert.rejects(w.读取config_JSON({KV},'edge.test',id,'UA',true),/write failure/);
	assert.equal((await w.读取config_JSON({KV},'edge.test',id)).PATH,'/saved');
});
test('usage cache isolates KV bindings and ignores stale completions after invalidation',async()=>{
	const a={}, b={}, pending=Promise.withResolvers();
	const old=w.缓存用量(a,'ref',()=>pending.promise);
	assert.equal(await w.缓存用量(b,'ref',()=>2),2);
	w.失效KV短缓存(a,'cf.json');
	assert.equal(await w.缓存用量(a,'ref',()=>3),3);
	pending.resolve(1);
	assert.equal(await old,1);
	assert.equal(await w.缓存用量(a,'ref',()=>4),3);
	assert.equal(await w.缓存用量(b,'ref',()=>4),2);
});
test('maintenance switch stops all route families before accessing configuration', async () => {
	const env={SERVICE_DISABLED:'1',get ADMIN(){throw Error('unexpected access')}};
	for (const path of ['/', '/admin', '/version', '/sub', '/?bridge', '/api/v1/ws', '/api/v1/session']) {
		const response=await w.worker.fetch(new Request('https://edge.test'+path),env,{});
		assert.equal(response.status,503);
		assert.equal(response.headers.get('cache-control'),'no-store');
	}
});
test('management checks precede KV, body parsing and outbound setup', async () => {
	let reads=0, writes=0;
	const env={ADMIN:'example', UUID:id, OFF_LOG:'1', get PROXYIP(){throw Error('unexpected setup')},
		KV:{get(k){reads++;return k==='log.json'?'[]':null},put(){writes++}}};
	const send=(path,options={})=>w.worker.fetch(new Request('https://edge.test'+path,options),env,{waitUntil(){}});
	const payload={method:'POST',body:'invalid'};
	const reject=await send('/admin/config.json',payload);
	assert.equal(reject.status,302);
	assert.equal(reject.headers.get('location'),'/login');
	const login=await send('/login',{method:'POST',body:'password=example'});
	const cookie=login.headers.get('set-cookie').split(';')[0];
	assert.equal((await send('/admin/init',{headers:{cookie,origin:'https://elsewhere.test'}})).status,403);
	assert.equal((await send('/admin/config.json',{...payload,headers:{cookie}})).status,400);
	assert.equal((await send('/admin/tg.json',{method:'POST',headers:{cookie},body:'x'.repeat(65537)})).status,413);
	assert.equal((await send('/admin',{headers:{cookie,Upgrade:'websocket'}})).status,403);
	assert.equal(reads,0);
	assert.equal(writes,0);
	assert.equal((await send('/admin/log.json',{headers:{cookie}})).status,200);
	assert.equal(reads,1);
});
test('missing or blank credentials disable all request handlers', async () => {
	for (const path of ['/', '/version', '/api/v1/session', '/api/v1/ws', '/?bridge', '/sub', '/admin']) {
		for (const env of [{}, {ADMIN:'   '}]) {
			const response = await w.worker.fetch(new Request('https://edge.test'+path), env, {});
			assert.equal(response.status,503);
		}
	}
});
test('version requires a complete matching UUID', async () => {
	const req = value => new Request('https://edge.test/version?uuid='+value);
	for (const value of ['',id.replace('89ab','89ac')]) {
		assert.equal((await w.worker.fetch(req(value),{UUID:id},{})).status,403);
	}
	assert.equal((await w.worker.fetch(req(id.toUpperCase()),{UUID:id},{})).status,200);
});
test('login enforces a streamed size limit and accepts valid forms', async () => {
	const login = body => w.worker.fetch(new Request('https://edge.test/login',{method:'POST',body,duplex:'half'}),
		{UUID:id,ADMIN:'sample',KV:{get(){}}},{});
	const ok = await login('password=sample');
	assert.equal(ok.status,200);
	assert.ok(ok.headers.get('set-cookie')?.includes('HttpOnly'));
	const body = new ReadableStream({start(c){c.enqueue(new Uint8Array(16384));c.enqueue(new Uint8Array(1));c.close()}});
	assert.equal((await login(body)).status,413);
});
test('Pages preview: version endpoint runs without Cloudflare metadata', async () => {
	const req = new Request('https://edge.test/version?uuid=' + id);
	const res = await w.worker.fetch(req, {UUID:id}, {});
	assert.equal(res.status, 200);
	assert.ok((await res.json()).Version > 0);
});
const query = Uint8Array.from([0, 17, 1,0,0,1,0,0,0,0,0,0,1,97,0,0,1,0,1]);
const answer = query.slice();
answer[2] = 129;
const frame = w.DNS长度帧;
const concat = (...parts) => Uint8Array.from(parts.flatMap(p => [...p]));
function channel() {
	return {readyState: 1, received: [], send(data) {this.received.push(new Uint8Array(data))}};
}
test('gRPC/dns fragmentation at every boundary and contiguous views', () => {
	for (const grpc of [false,true]) {
		const header = grpc ? [0,0,0,0,19] : [0,19];
		const data = concat(header, query, header, answer);
		for (let i = 0; i <= data.length; ++i) {
			const read = w.创建长度帧解析器(grpc);
			assert.deepEqual([...read(data.slice(0,i)), ...read(data.slice(i))], [query,answer]);
		}
		assert.equal([...w.创建长度帧解析器(grpc)(data)][1].buffer, data.buffer);
	}
	assert.throws(() => [...w.创建长度帧解析器(true)([0,255,255,255,255])]);
});
test('VLESS: DoH strips one prefix, response header appears exactly once', async () => {
	const sent = [], socket = channel(), state = {};
	const edge = runtime(async (_, {body}) => { sent.push(body); return new Response(answer) });
	const both = concat(frame(query), frame(query));
	await edge.forwardataudp(both.slice(0,1), socket, [0,0], {}, state);
	await edge.forwardataudp(both.slice(1), socket, null, {}, state);
	assert.deepEqual(sent, [query,query]);
	assert.deepEqual(socket.received, [concat([0,0],frame(answer)),frame(answer)]);
});
test('Trojan: transaction ID may equal length, preserve address, port and CRLF', async () => {
	const sent = [], socket = channel(), state = {};
	const edge = runtime(async (_, {body}) => { sent.push(body); return new Response(answer) });
	const prefix = [1,8,8,8,8,0,53,0,19,13,10];
	const data = concat(prefix, query);
	await edge.转发木马UDP数据(data.slice(0,10),socket,state,{});
	await edge.转发木马UDP数据(data.slice(10),socket,state,{});
	assert.deepEqual(sent,[query]);
	assert.deepEqual(socket.received,[concat(prefix,answer)]);
});
test('DoH ID mismatch triggers TCP DNS and split reply is reassembled', async () => {
	const socket = channel(), writes = [];
	let closed = false;
	const tcp = {opened: Promise.resolve(), close(){ closed = true },
		writable: new WritableStream({write(b){writes.push(b)}}),
		readable: new ReadableStream({start(c){ for(const b of frame(answer)) c.enqueue(Uint8Array.of(b)); c.close() }})};
	const bad = answer.slice();
	bad[0]++;
	await runtime(async () => new Response(bad)).forwardataudp(frame(query),socket,null,{fetcher:{connect:()=>tcp}},{});
	assert.deepEqual(writes,[frame(query)]);
	assert.deepEqual(socket.received,[frame(answer)]);
	assert.ok(closed);
});
test('KV isolation, concurrent read coalescing and invalidation during flight', async () => {
	const deferred = Promise.withResolvers();
	let n = 0;
	const kv = { get: () => ++n === 1 ? deferred.promise : 'new' };
	const a = w.读取KV短缓存(kv,'config'), b = w.读取KV短缓存(kv,'config');
	w.失效KV短缓存(kv,'config');
	assert.equal(await w.读取KV短缓存(kv,'config'),'new');
	deferred.resolve('old');
	assert.deepEqual(await Promise.all([a,b]),['old','old']);
	assert.equal(await w.读取KV短缓存(kv,'config'),'new');
	assert.equal(n,2);
	assert.equal(await w.读取KV短缓存({get:()=> 'other'},'config'),'other');
});
test('oversized and stalled upstream bodies cancel the live stream', async () => {
	for (const mode of ['declared','chunked','stalled']) {
		let cancelled = false;
		const body = new ReadableStream({
			start(c) { if (mode === 'chunked') c.enqueue(new Uint8Array(20)) },
			cancel() { cancelled = true }
		});
		await assert.rejects(w.读取限制响应字节(new Response(body,{headers:mode==='declared'?{'content-length':'20'}:{}}),10,20), /large|timed out/);
		assert.ok(cancelled);
	}
});
test('dial race closes pending losers, fast successes suppress delayed backups', async () => {
	for (const delay of [undefined,0,100]) {
		const calls = [], writes = [];
		const fetcher = {connect() {
			const other = Promise.withResolvers();
			const tcp = {opened: calls.length ? other.promise : Promise.resolve(), closedByUs:false,
				close(){this.closedByUs = true; other.reject(Error('closed'))},
				writable:new WritableStream({write(b){writes.push(b)}})};
			calls.push(tcp);
			return tcp;
		}};
		const ctx = {拨号配置:delay === undefined ? {} : {TCP并发拨号数:2,错峰毫秒:delay}};
		const winner = await w.forwardataTCP('host.test',443,query,channel(),null,{},id,{fetcher},ctx,false,null,true);
		assert.equal(winner,calls[0]);
		assert.equal(calls.length, delay === 0 ? 2 : 1);
		if (delay === 0) assert.ok(calls[1].closedByUs);
		assert.deepEqual(writes,[query]);
	}
});
test('subscription source fanout bounded, duplicates removed', async () => {
	let active=0, peak=0, total=0;
	const edge=runtime(async () => {
		++total;
		peak=Math.max(peak,++active);
		await new Promise(resolve=>setTimeout(resolve,3));
		active--;
		return new Response('192.0.2.1:443');
	});
	const urls=Array.from({length:10},(_,i)=>'https://source.test/'+i);
	await edge.请求优选API([...urls,...urls]);
	assert.equal(total,10);
	assert.equal(peak,4);
});
async function subscription(cfg, params) {
	const entries = new Map([
		['config.json',JSON.stringify({优选订阅生成:{本地IP库:{随机IP:false}},PATH:'/edge', ...cfg})],
		['ADD.txt','192.0.2.1:443#same\n[2001:db8::1]:8443#same\n192.0.2.5:65537#bad']
	]);
	const token = await w.MD5MD5('edge.test'+id);
	const req = new Request('https://edge.test/sub?token='+token+'&'+params,{headers:{'User-Agent':'Mozilla/5.0'}});
	req.cf = {colo:'TEST'};
	const env={ADMIN:'test',UUID:id,OFF_LOG:'1',KV:{get:k=>entries.get(k),put:(k,v)=>entries.set(k,v)}};
	const res = await w.worker.fetch(req,env,{waitUntil(){}});
	assert.equal(res.status,200);
	return res.text();
}
test('native YAML route: AUTO actually checks external TLS, names unique, XMUX exclusive',async()=>{
	const cfg={连接复用:{启用:true,xmux:{maxConcurrency:8,maxConnections:2,hKeepAlivePeriod:-1}}};
	const doc=parse(await subscription(cfg,'clash&native=1&xhttp=1'));
	const [auto,select]=doc['proxy-groups'];
	assert.equal(auto['expected-status'],204);
	assert.equal(w.isSpeedTestSite(new URL(auto.url).hostname),false);
	assert.equal(select.proxies[0],auto.name);
	assert.equal(new Set(auto.proxies).size,2);
	assert.deepEqual(auto.proxies,doc.proxies.map(p=>p.name));
	for(const node of doc.proxies){
		assert.equal(node.network,'xhttp');
		assert.equal(node.uuid,id);
		assert.deepEqual(node.alpn,['h2']);
		const reuse=node['xhttp-opts']['reuse-settings'];
		assert.equal(reuse['max-concurrency'],8);
		assert.equal(reuse['h-keep-alive-period'],-1);
		assert.ok(!('max-connections' in reuse));
	}
});
test('native SS, Trojan gRPC, WS and original mixed URI paths',async()=>{
	const ss=parse(await subscription({协议类型:'ss',SS:{TLS:false}},'clash&native=1')).proxies[0];
	assert.equal(ss.port,80);
	assert.equal(ss['plugin-opts'].path,'/edge?enc=aes-128-gcm');
	const trojan=parse(await subscription({协议类型:'trojan',传输协议:'GRPC'},'clash&native=1')).proxies[0];
	assert.equal(trojan.network,'grpc');
	assert.equal(parse(await subscription({},'clash&native=1&xhttp=0')).proxies[0].network,'ws');
	assert.ok((await subscription({},'target=mixed')).startsWith('vless://'+id+'@'));
});

function vless(cmd,port) {
	return concat([0],Buffer.from(id.replaceAll('-',''),'hex'),[0,cmd,port>>8,port&255,1,192,0,2,1]);
}
function post(chunks,grpc=false) {
	const req=new Request('https://edge.test/edge',{
		method:'POST',duplex:'half',
		headers:{'content-type':grpc?'application/grpc':'application/octet-stream'},
		body:new ReadableStream({start(c){for(const part of chunks)c.enqueue(part);c.close()}})
	});
	req.cf={colo:'TEST'};
	return req;
}
const env={UUID:id,TCP_CONCURRENT_DIAL:'1'};
test('XHTTP TCP via HTTP entrypoint: split header, first data once, both uplink modes', {timeout:3000},async()=>{
	for(const mode of ['0','1']){
		const writes=[];
		let output,closed=false;
		const tcp={opened:Promise.resolve(),close(){closed=true},
			readable:new ReadableStream({start(c){output=c}}),
			writable:new WritableStream({write(b){writes.push(b.slice())},close(){output.enqueue(answer);output.close()}})};
		const first=concat(vless(1,443),query);
		const req=post([first.slice(0,7),first.slice(7),answer,query]);
		req.fetcher={connect:()=>tcp};
		const res=await w.worker.fetch(req,{...env,XHTTP_DIRECT_PIPE:mode},{});
		assert.equal(res.status,200);
		assert.deepEqual(new Uint8Array(await res.arrayBuffer()),concat([0,0],answer));
		assert.deepEqual(concat(...writes),concat(query,answer,query));
		await new Promise(resolve=>setImmediate(resolve));
		assert.ok(closed);
	}
});
test('HTTP entrypoints: gRPC and XHTTP preserve two VLESS DNS frames', {timeout:3000},async()=>{
	const packet=concat(vless(2,53),frame(query),frame(query));
	const grpc=b=>concat([0,0,0,0,b.length+2,10,b.length],b);
	for(const transport of ['grpc','xhttp']){
		const edge=runtime(async()=>new Response(answer));
		const wire=transport==='grpc'?concat(grpc(packet.slice(0,27)),grpc(packet.slice(27))):packet;
		const req=post([wire.slice(0,3),wire.slice(3,31),wire.slice(31)],transport==='grpc');
		const res=await edge.worker.fetch(req,env,{});
		assert.equal(res.status,200);
		const data=new Uint8Array(await res.arrayBuffer());
		const plain=transport==='grpc'?concat(...[...w.创建长度帧解析器(true)(data)].map(b=>b.subarray(2))):data;
		assert.deepEqual(plain,concat([0,0],frame(answer),frame(answer)));
	}
});
