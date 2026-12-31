// Local-only transport benchmark. Use Node 22+, ws, miniflare 5 and a local git history.
const { Miniflare } = require('miniflare');
const WebSocket = require('ws');
const http = require('node:http');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const {openTrial,summarize,percentile,workerdCounters,resourceDelta}=require('./loopback-metrics.cjs');
const uuid = '01234567-89ab-4cde-8012-3456789abcde';
const mib = Number(process.env.BENCH_MIB || 4);
const rounds = Number(process.env.BENCH_ROUNDS || 9);
const chunkSize = Number(process.env.BENCH_CHUNK || 16384);
assert(Number.isInteger(mib) && mib >= 1 && mib <= 32);
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 100);
assert(Number.isInteger(chunkSize) && chunkSize >= 512 && chunkSize <= 65536);
const data = randomBytes(mib * 1048576);
const prompt = randomBytes(128);
const ack = Buffer.from('OK');
const now = () => performance.now();
const protocols = (process.env.BENCH_PROTOCOLS || 'ws,xhttp,grpc').split(',');
const refs = process.argv.slice(2);
if (!refs.length) refs.push('6040f25','working');
assert.equal(new Set(refs).size,refs.length);
assert(refs.every(r=>r==='working'||r==='direct'||/^[a-f0-9]{7,40}$/i.test(r)),'use a local commit hash or working');
function grpc(b) {
	const header = Buffer.alloc(11);
	header[5] = 10;
	let i=6, n=b.length;
	while(n>=128){header[i++]=128|(n&127);n>>>=7}
	header[i++] = n;
	header.writeUInt32BE(b.length+i-5,1);
	return Buffer.concat([header.subarray(0,i),b]);
}
function decoder(onData) {
	let pending=Buffer.alloc(0);
	return function receive(bytes) {
		const input=pending.length?Buffer.concat([pending,bytes]):bytes;
		let i=0;
		while(input.length-i>=5){
			const end=i+5+input.readUInt32BE(i+1);
			if(end>input.length)break;
			assert.equal(input[i],0);assert.equal(input[i+5],10);
			i+=6;
			let length=0,shift=0,byte;
			do{assert(i<end && shift<32);byte=input[i++];length|=(byte&127)<<shift;shift+=7}while(byte&128);
			assert.equal(length,end-i);
			onData(input.subarray(i,end));
			i=end;
		}
		pending=input.subarray(i);
	};
}
// Target sends nothing until a request arrives. It acknowledges an upload only after verifying all bytes.
function target(socket,stats) {
	let stage=0, used=0;
	socket.setNoDelay(true);
	socket.setTimeout(12000,()=>socket.destroy());
	socket.on('data',b=>{
		if(stage<2){
			if(b.length!==1 || b[0]!==stage+1)return socket.destroy(Error('invalid test command'));
			socket.write(stage++===0?prompt:data);
			return;
		}
		if(!data.subarray(used,used+b.length).equals(b))return socket.destroy(Error('payload mismatch'));
		used+=b.length;
		if(used===data.length){stats.receivedAt=now();socket.write(ack)}
	});
}
async function start(ref,port){
	const contents = ref==='working'||ref==='direct'?readFileSync('_worker.js','utf8'):execFileSync('git',['show',ref+':_worker.js'],{encoding:'utf8',maxBuffer:8e6});
	const env={UUID:uuid,PROXYIP:'127.0.0.1:'+port,OFF_LOG:'1'};
	if(ref==='direct')env.XHTTP_DIRECT_PIPE='1';
	for(const k in env)env[k]={type:'text',value:env[k]};
	const mf=new Miniflare({host:'127.0.0.1',cf:false,workers:[{config:{name:'edge',compatibilityDate:'2026-12-15',env,
		manifest:{mainModule:'_worker.js',modules:{'_worker.js':{type:'esm',contents}}}}}]});
	try{return {mf,ref,url:new URL('/edge',await mf.ready)}}catch(e){await mf.dispose();throw e}
}
function run(url,protocol,{port,stats}) {
	return new Promise((resolve,reject)=>{
		const packet=Buffer.concat([Buffer.of(0),Buffer.from(uuid.replaceAll('-',''),'hex'),Buffer.of(0,1,port>>8,port&255,1,127,0,0,1,1)]);
		const ws=protocol==='ws', rpc=protocol==='grpc';
		let client,done=false,start,first,downloadStart,firstDownloadByte,uploadStart,uploadEnd;
		let stage=0,offset=0,header=2;
		const timer=setTimeout(()=>finish(Error('timeout')),10000);
		function finish(err) {
			if(done)return;
			done=true;
			clearTimeout(timer);
			if(ws)client?.terminate();else client?.destroy();
			if(err)return reject(Error(protocol+' stage='+stage+' bytes='+offset+' '+err.message));
			const {receivedAt}=stats;
			if(!(receivedAt>uploadStart))return reject(Error('missing upload timing'));
			resolve({first:first-start,down:data.length*8/1000/(uploadStart-downloadStart),
				up:data.length*8/1000/(receivedAt-uploadStart),ack:uploadEnd-receivedAt,
				downloadBody:uploadStart>firstDownloadByte?data.length*8/1000/(uploadStart-firstDownloadByte):null});
		}
		function send(b){if(ws)client.send(b);else client.write(rpc?grpc(b):b)}
		function body(b){
			if(done)return;
			if(header){
				const count=Math.min(header,b.length);
				for(let i=0;i<count;++i)assert.equal(b[i],0);
				header-=count;
				b=b.subarray(count);
				if(!b.length)return;
			}
			const expected=stage===0?prompt:stage===1?data:ack;
			if(!first)first=now();
			if(stage===1&&!firstDownloadByte)firstDownloadByte=now();
			if(!expected.subarray(offset,offset+b.length).equals(b))return finish(Error('content mismatch'));
			offset+=b.length;
			if(offset!==expected.length)return;
			offset=0;
			if(stage===0){stage++;downloadStart=now();send(Buffer.of(2));return}
			if(stage===1){
				stage++;uploadStart=now();
				for(let i=0;i<data.length;i+=chunkSize)send(data.subarray(i,i+chunkSize));
				return;
			}
			uploadEnd=now();finish();
		}
		const consume=rpc?decoder(body):body;
		const input=b=>{try{consume(b)}catch(e){finish(e)}};
		const begin=()=>{start=now();send(packet)};
		if(ws){
			client=new WebSocket(url.href.replace('http:','ws:'),{perMessageDeflate:false});
			client.on('open',begin).on('message',input).on('close',()=>finish(Error('socket closed')));
		}else{
			client=http.request(url,{agent:false,method:'POST',headers:{'Content-Type':rpc?'application/grpc':'application/octet-stream'}},res=>{
				if(res.statusCode!==200)return finish(Error('HTTP '+res.statusCode));
				res.on('data',input).on('error',finish).on('end',()=>finish(Error('early EOF')));
			});
			client.once('socket',s=>s.once('connect',begin));
		}
		client.on('error',finish);
	});
}
async function main(){
	// The fallback address terminates locally. Never count a retry as a successful direct trial.
	let fallbacks=0;
	const server=net.createServer(socket=>{fallbacks++;socket.destroy()});
	server.listen(0,'127.0.0.1');
	await once(server,'listening');
	const port=server.address().port;
	const workers=[];
	try{
		let known=workerdCounters();
		for(const ref of refs){
			const worker=await start(ref,port);
			workers.push(worker);
			const current=workerdCounters();
			const added=[...current.keys()].filter(k=>!known.has(k));
			if(added.length===1)worker.processKey=added[0];
			known=current;
		}
		for(const protocol of protocols){
			assert(['ws','xhttp','grpc'].includes(protocol));
			const samples=Object.fromEntries(refs.map(r=>[r,[]]));
			let before;
			for(let k=0;k<=rounds;k++){
				if(k===1)before=workerdCounters();
				const shift=k%workers.length;
				for(const {url,ref} of workers.slice(shift).concat(workers.slice(0,shift))){
					const initial=fallbacks;
					const trial=await openTrial(target);
					let result;
					try{result=await run(url,protocol,trial)}
					catch(err){result={error:err.message.slice(0,160)}}
					const stats=await trial.finish();
					if(fallbacks!==initial)result.error='unexpected fallback';
					if(result.error || stats.forcedCloses || stats.socketErrors || stats.closed!==stats.connections)process.exitCode=1;
					if(k)samples[ref].push({...stats,...result});
					else if(result.error)throw Error('warmup '+ref+' '+result.error);
				}
			}
			const after=workerdCounters();
			for(const {ref,processKey} of workers){
				const p=(key,q=.5)=>percentile(samples[ref].filter(s=>!s.error).map(s=>s[key]),q);
				const audit=summarize(samples[ref],data.length+2,data.length+prompt.length+ack.length);
				if(audit.byteMismatches)process.exitCode=1;
				if(process.env.BENCH_RAW==='1')console.log(JSON.stringify({protocol,ref,samples:samples[ref]}));
				console.log(JSON.stringify({protocol,ref,mib,chunkSize,rounds,firstMs:p('first'),firstP95:p('first',.95),
					downMbps:p('down'),upMbps:p('up'),ackMs:p('ack'),downloadBodyMbps:p('downloadBody'),
					audit,workerd:resourceDelta(before.get(processKey),after.get(processKey),rounds)}));
			}
		}
	} finally {
		await Promise.all(workers.map(w=>w.mf.dispose()));
		server.close();
	}
}
main().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1});
