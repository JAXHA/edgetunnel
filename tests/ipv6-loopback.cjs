// Integration test. The only target is an ephemeral local IPv6 echo server.
const {Miniflare}=require('miniflare');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {createServer}=require('node:net');
const file=process.argv[2] || '_worker.js';
const UUID='01234567-89ab-4cde-8012-3456789abcde';
async function run(){
	const payload=Buffer.from('local IPv6 test');
	const chunks=[];
	const server=createServer(socket=>{
		socket.on('error',()=>{});
		socket.on('data',chunk=>{
			chunks.push(chunk);
			if(Buffer.concat(chunks).length>=payload.length)socket.end(Buffer.concat(chunks));
		});
		socket.setTimeout(3000,()=>socket.destroy());
	});
	server.listen(0,'::1');
	await once(server,'listening');
	let mf;
	try {
		const port=server.address().port;
		const env={UUID:{type:'text',value:UUID},TCP_CONCURRENT_DIAL:{type:'text',value:'1'},
			PROXYIP:{type:'text',value:'127.0.0.1:'+port}};
		const contents=readFileSync(file,'utf8');
		mf=new Miniflare({cf:false,host:'127.0.0.1',workers:[{config:{
			name:'edge',compatibilityDate:'2026-12-15',env,
			manifest:{mainModule:'_worker.js',modules:{'_worker.js':{type:'esm',contents}}}
		}}]});
		const body=Buffer.concat([Buffer.of(0),Buffer.from(UUID.replaceAll('-',''),'hex'),
			Buffer.of(0,1,port>>8,port&255,3),Buffer.alloc(15),Buffer.of(1),payload]);
		const response=await mf.dispatchFetch('https://edge.test/edge',{cf:{colo:'TEST'},method:'POST',
			headers:{'content-type':'application/octet-stream'},body,signal:AbortSignal.timeout(7000)});
		assert.equal(response.status,200);
		assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.concat([Buffer.of(0,0),payload]));
		assert.deepEqual(Buffer.concat(chunks),payload);
		console.log(file,'workerd IPv6 loopback OK');
	} finally {
		server.close();
		await mf?.dispose();
	}
}
run().catch(e=>{console.error(e);process.exitCode=1});
