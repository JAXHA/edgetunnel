import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { parse } = createRequire(import.meta.url)('yaml');
const src = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8')
	.replace("import { connect as cloudflareConnect } from 'cloudflare:sockets';", '');
const id = '01234567-89ab-4cde-8012-3456789abcde';
const load = new Function('fetch', 'crypto', src.replace('export default {', 'const worker = {') +
	'\nreturn {worker, MD5MD5, 创建长度帧解析器, forwardataudp, 转发木马UDP数据, DNS长度帧, 读取KV短缓存, 失效KV短缓存, 读取限制响应字节, isSpeedTestSite, forwardataTCP, 请求优选API, 获取传输协议配置, TlsClient, 创建SSTP读取器, 创建请求TCP连接器, httpConnect, 泵送XHTTP上行, 封装gRPC下行帧, connectStreams};');
const runtime = (fetch = async () => {throw Error('offline')}) => load(fetch, {
	subtle: {digest: async (alg, data) => Uint8Array.from(createHash(alg).update(data).digest()).buffer}
});
const w = runtime();
test('gRPC varint boundaries: frame length exactly matches bytes',()=>{
	for (const n of [0,1,127,128,16383,16384,32768,65536]) {
		const bytes=new Uint8Array(n).fill(173);
		const packet=w.封装gRPC下行帧(bytes);
		assert.equal(new DataView(packet.buffer).getUint32(1),packet.length-5);
		assert.equal(packet[5],10);
		let at=6,length=0,shift=0;
		do {
			length+=(packet[at]&127)*2**shift;
			shift+=7;
		} while(packet[at++]&128);
		assert.equal(length,n);
		assert.deepEqual(packet.subarray(at),bytes);
	}
});
test('XHTTP upload preserves order at bulk handoff, including a pending short block',{timeout:2000},async()=>{
	const sizes=[2,3,4096,18000,8,20000,17,40000,19,77777];
	const parts=sizes.map((n,i)=>new Uint8Array(n).fill(i+1));
	const result=[];
	let handedOff=0, closed=0;
	const source=new ReadableStream({start(c){for(const chunk of parts)c.enqueue(chunk);c.close()}});
	const pipe=source.pipeTo.bind(source);
	source.pipeTo=(dest,opts)=>{handedOff++;assert.equal(source.locked,false);assert.equal(dest.locked,false);return pipe(dest,opts)};
	const dest=new WritableStream({async write(b){await Promise.resolve();result.push(b)},close(){closed++}});
	await w.泵送XHTTP上行(source,dest,new AbortController().signal);
	assert.equal(handedOff,1);
	assert.equal(closed,1);
	assert.deepEqual(Buffer.concat(result),Buffer.concat(parts));
});
test('XHTTP timer flush runs while waiting for input, errors release both locks',{timeout:1500},async()=>{
	const reset=Error('write failed');
	const controller=new AbortController();
	let cancelled=false;
	const source=new ReadableStream({start(c){c.enqueue(Uint8Array.of(1));c.enqueue(Uint8Array.of(2))},cancel(){cancelled=true}});
	const dest=new WritableStream({write(b){if(b[0]===2)throw reset}});
	await assert.rejects(w.泵送XHTTP上行(source,dest,controller.signal),/write failed/);
	assert.equal(cancelled,true);
	assert.equal(source.locked,false);
	assert.equal(dest.locked,false);
});
test('XHTTP cancellation does not flush stale bytes, including after stream handoff',{timeout:1500},async()=>{
	for(const size of [10,65536]){
		const ctl=new AbortController();
		let cancelled=false, aborted=false;
		const source=new ReadableStream({start(c){c.enqueue(new Uint8Array(size))},cancel(){cancelled=true}});
		const dest=new WritableStream({write(){setImmediate(()=>ctl.abort(Error('cancelled')))},abort(){aborted=true}});
		await assert.rejects(w.泵送XHTTP上行(source,dest,ctl.signal),/cancelled/);
		assert.ok(cancelled && aborted);
		assert.equal(source.locked||dest.locked,false);
	}
});
test('downlink delivers small first reply before any timer, preserving buffered order on EOF',{timeout:1500},async()=>{
	let source;
	const chunks=[];
	const readable=new ReadableStream({start(c){source=c}});
	const ws={readyState:1,send(b){chunks.push(b)},close(){this.readyState=3}};
	const drain=w.connectStreams({readable,close(){}},ws,Uint8Array.of(0,0));
	source.enqueue(Uint8Array.of(1));
	for(let i=0;i<8&&!chunks.length;i++)await Promise.resolve();
	assert.deepEqual(chunks,[Uint8Array.of(0,0,1)]);
	source.enqueue(Uint8Array.of(2));
	source.enqueue(Uint8Array.of(3));
	source.enqueue(new Uint8Array(65536).fill(4));
	source.enqueue(Uint8Array.of(5));
	source.close();
	await drain;
	assert.deepEqual(Buffer.concat(chunks),Buffer.concat([Buffer.of(0,0,1,2,3),Buffer.alloc(65536,4),Buffer.of(5)]));
});
test('HTTP CONNECT authority and Host use a single IPv6 bracket pair',async()=>{
	for(const host of ['2001:db8::1','[2001:db8::1]']){
		let sent='';
		const socket={
			readable:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('HTTP/1.1 200 OK\r\n\r\n'));c.close()}}),
			writable:new WritableStream({write(b){sent+=new TextDecoder().decode(b)}})
		};
		await w.httpConnect(host,443,null,false,()=>socket,{hostname:'example.test',port:80});
		assert.ok(sent.startsWith('CONNECT [2001:db8::1]:443 HTTP/1.1\r\nHost: [2001:db8::1]:443\r\n'));
	}
});
test('IPv6 normalization only affects the socket address, never parameters or hostnames',()=>{
	const calls=[];
	const dial=w.创建请求TCP连接器({fetcher:{connect(...args){calls.push(args);return {}}}});
	const init={secureTransport:'on'};
	for(const [hostname,expected] of [
		['2001:db8:0:3:0:0:0:1','[2001:db8:0:3:0:0:0:1]'],
		['2001:db8::','[2001:db8::]'],['[::1]','[::1]'],['example.test','example.test'],['192.0.2.1','192.0.2.1']
	]){
		dial(Object.freeze({hostname,port:443}),init);
		assert.deepEqual(calls.pop(),[{hostname:expected,port:443},init]);
	}
});
test('TLS timeout cancels pending read before unlock, preserving the original failure',{timeout:1000},async()=>{
	const actions=[];
	const reader={
		read(){return new Promise(()=>{})},
		cancel(){actions.push('cancel');return Promise.reject(Error('cancel failed'))},
		releaseLock(){actions.push('release');throw Error('lock still pending')}
	};
	const tls=Object.assign(Object.create(w.TlsClient.prototype),{
		timeout:10,recordParser:{next:()=>null},
		socket:{readable:{getReader:()=>reader},close(){actions.push('close');return Promise.reject(Error('closed'))}}
	});
	await assert.rejects(tls.read(),/TLS read timeout/);
	assert.deepEqual(actions,['cancel','close','release']);
});
test('successful TLS reads disarm timers and genuine read errors are preserved',async()=>{
	const tls=Object.assign(Object.create(w.TlsClient.prototype),{timeout:10});
	let cancelled=false;
	const reader={read:async()=>({done:true}),cancel(){cancelled=true}};
	assert.deepEqual(await tls.readChunk(reader),{done:true});
	await assert.rejects(tls.readChunk({read:async()=>{throw Error('read reset')}}),/read reset/);
	await new Promise(resolve=>setTimeout(resolve,25));
	assert.equal(cancelled,false);
});
test('SSTP data EOF requires a complete frame; handshake and truncated EOF reject',async()=>{
	const input=(...pieces)=>w.创建SSTP读取器(new ReadableStream({start(c){
		for(const p of pieces)c.enqueue(Uint8Array.from(p));
		c.close();
	}}).getReader());
	const stream=input([16,0],[0,6,1],[2,16,0,0,4]);
	assert.deepEqual((await stream.readPacket(100,true)).body,Uint8Array.of(1,2));
	assert.equal((await stream.readPacket(100,true)).body.length,0);
	assert.equal(await stream.readPacket(100,true),null);
	await assert.rejects(input().readPacket(100),/SSTP socket closed/);
	for(const partial of [[16],[16,0,0],[16,0,0,5],[16,0,0,6,1]]){
		await assert.rejects(input(partial).readPacket(100,true),/SSTP socket closed/);
	}
	await assert.rejects(input([16,0,0,3]).readPacket(100,true),/Invalid SSTP packet length/);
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
	for (const delay of [0,100]) {
		const calls = [], writes = [];
		const fetcher = {connect() {
			const other = Promise.withResolvers();
			const tcp = {opened: calls.length ? other.promise : Promise.resolve(), closedByUs:false,
				close(){this.closedByUs = true; other.reject(Error('closed'))},
				writable:new WritableStream({write(b){writes.push(b)}})};
			calls.push(tcp);
			return tcp;
		}};
		const ctx = {拨号配置:{TCP并发拨号数:2,错峰毫秒:delay}};
		const winner = await w.forwardataTCP('host.test',443,query,channel(),null,{},id,{fetcher},ctx,false,null,true);
		assert.equal(winner,calls[0]);
		assert.equal(calls.length, delay ? 1 : 2);
		if (!delay) assert.ok(calls[1].closedByUs);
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
		['edt:v1:host:edge.test:config.json',JSON.stringify({优选订阅生成:{本地IP库:{随机IP:false}},PATH:'/edge', ...cfg})],
		['edt:v1:host:edge.test:ADD.txt','192.0.2.1:443#same\n[2001:db8::1]:8443#same\n192.0.2.5:65537#bad']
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
test('XHTTP: IPv6 literal, early closed rejection, intact application bytes', {timeout:1500}, async()=>{
	const header=concat(vless(1,443).slice(0,-5),[3,32,1,13,184,0,0,0,0,0,0,0,0,0,0,0,1]);
	const req=post([header.slice(0,24),concat(header.slice(24),query)]);
	const calls=[],writes=[];
	req.fetcher={connect(opts){
		calls.push(opts);
		let out;
		return {opened:Promise.resolve(),closed:Promise.reject(Error('early close signal')),
			readable:new ReadableStream({start(c){out=c}}),
			writable:new WritableStream({write(data){writes.push(data.slice())},close(){out.enqueue(answer);out.close()}}),
			close(){return Promise.reject(Error('already closed'))}};
	}};
	const response=await w.worker.fetch(req,env,{});
	assert.equal(response.status,200);
	assert.deepEqual(new Uint8Array(await response.arrayBuffer()),concat([0,0],answer));
	assert.deepEqual(calls,[{hostname:'[2001:db8:0:0:0:0:0:1]',port:443}]);
	assert.deepEqual(concat(...writes),query);
	await new Promise(resolve=>setImmediate(resolve));
});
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
