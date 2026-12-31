// HTTP entrypoint tests. No production credentials, external requests or real KV.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { parse } = require('yaml');
const src = readFileSync(require('node:path').join(__dirname,'..','_worker.js'),'utf8')
	.replace("import { connect as cloudflareConnect } from 'cloudflare:sockets';",'')
	.replace('export default {','const worker = {');
const id='01234567-89ab-4cde-8012-3456789abcde';
const placeholder='00000000-0000-4000-8000-000000000000';
const converter=[
	'proxies:',
	'  - {name: "A example.com", server: 192.0.2.4, port: 443, type: vless, uuid: '+placeholder+', tls: true, servername: example.com, network: ws, ws-opts: {path: /demo, headers: {Host: example.com}}}',
	'  - name: B',
	'    type: vless',
	'    server: 192.0.2.5',
	'    uuid: "'+placeholder+'"',
	'    servername: old.test',
	'    network: ws',
	'    ws-opts:',
	'      headers:',
	'        Host: "old.test"',
	'  - {name: other, type: vless, server: 192.0.2.8, uuid: 22222222-2222-4222-8222-222222222222, servername: third.test, network: ws, ws-opts: {headers: {Host: third.test}}}',
	'rules:',
	'  - DOMAIN,example.com,DIRECT'
].join('\n');
function fixture(legacy={}) {
	const entries=new Map(Object.entries(legacy)), pending=[];
	const kv={get:async k=>entries.get(k)??null,put:async(k,v)=>entries.set(k,v)};
	const fetch=async url=>{
		if(!String(url).includes('/sub?target=clash'))throw Error('unexpected external fetch');
		return new Response(converter);
	};
	const {worker,MD5MD5}=new Function('fetch','crypto',src+'\nreturn {worker,MD5MD5}')(
		fetch,{subtle:{digest:async(alg,b)=>Uint8Array.from(createHash(alg).update(b).digest()).buffer}}
	);
	const project=(domain,vars={})=>{
		const env={KV:kv,ADMIN:'test',UUID:id,OFF_LOG:'1',...vars};
		let cookie='';
		async function request(path,body) {
			const req=new Request('https://'+domain+path,{
				headers:{cookie,'User-Agent':'Mozilla/5.0','X-Forwarded-Host':'wrong.test'},
				method:body===undefined?'GET':'POST',body
			});
			req.cf={colo:'TEST'};
			const res=await worker.fetch(req,env,{waitUntil:p=>pending.push(p)});
			await Promise.all(pending.splice(0));
			return res;
		}
		async function login(){
			const res=await request('/login','password=test');
			assert.equal(res.status,200);
			cookie=res.headers.get('set-cookie').split(';')[0];
		}
		async function admin(path,body) {
			if(!cookie)await login();
			return request('/admin/'+path,body);
		}
		async function config(){const r=await admin('config.json');assert.equal(r.status,200);return r.json()}
		async function save(cfg){
			const r=await admin('config.json',JSON.stringify(cfg));
			assert.equal(r.status,200,await r.text());
		}
		async function setup(names,ip='192.0.2.1'){
			const cfg=await config();
			cfg.HOSTS=names;
			cfg.优选订阅生成.本地IP库.随机IP=false;
			await save(cfg);
			const r=await admin('ADD.txt',ip+':443#first\n192.0.2.2:443#second');
			assert.equal(r.status,200);
		}
		async function sub(query){
			const token=await MD5MD5(domain+id);
			const r=await request('/sub?token='+token+'&'+query);
			assert.equal(r.status,200);
			return r.text();
		}
		return {config,save,setup,admin,sub,request};
	};
	return {entries,project};
}
async function assertDomains(app,hosts) {
	for(const native of [0,1]) {
		const doc=parse(await app.sub('clash&native='+native));
		const nodes=doc.proxies.slice(0,2);
		assert.equal(nodes.length,2);
		for(const [index,node] of nodes.entries()){
			assert.equal(node.servername,hosts[index%hosts.length]);
			assert.equal(node['ws-opts'].headers.Host,node.servername);
			assert.equal(node.uuid,id);
		}
		if(!native){
			assert.equal(nodes[0].name,'A example.com');
			assert.equal(nodes[0].server,'192.0.2.4');
			assert.equal(doc.proxies[2].servername,'third.test');
			assert.equal(doc.proxies[2]['ws-opts'].headers.Host,'third.test');
			assert.equal(doc.rules[0],'DOMAIN,example.com,DIRECT');
		}
	}
}
test('foreign legacy config, credentials, addresses and logs cannot cross projects',async()=>{
	const {project,entries}=fixture({
		'config.json':JSON.stringify({HOST:'old.test',UUID:id,HOSTS:['old.test','alias.test'],PATH:'/old'}),
		'ADD.txt':'192.0.2.99', 'log.json':'["old"]', 'tg.json':'{"ChatID":"old"}','cf.json':'{"Email":"old"}'
	});
	const app=project('new.test',{HOST:'old.test'});
	const cfg=await app.config();
	assert.deepEqual(cfg.HOSTS,['new.test']);
	assert.equal(cfg.HOST,'new.test');
	assert.equal(cfg.PATH,'/');
	assert.equal(cfg.TG.ChatID,null);
	assert.equal(cfg.CF.Email,null);
	assert.deepEqual(await (await app.admin('log.json')).json(),[]);
	assert.equal(entries.size,5);
	await app.setup(['old.test']);
	await assertDomains(app,['new.test']);
	assert.equal(entries.get('ADD.txt'),'192.0.2.99');
	assert.equal(JSON.parse(entries.get('config.json')).HOST,'old.test');
});
test('two simultaneous projects keep independent lists, links, logs, address saves and reset',async()=>{
	const {project}=fixture();
	const a=project('a.test'),b=project('b.test');
	await Promise.all([a.setup(['one.test','two.test']),b.setup([], '192.0.2.42')]);
	await Promise.all([assertDomains(a,['one.test','two.test']),assertDomains(b,['b.test'])]);
	assert.match(await (await b.admin('ADD.txt')).text(),/^192\.0\.2\.42/);
	assert.match(await (await a.admin('ADD.txt')).text(),/^192\.0\.2\.1:/);
	const bLink=new URL((await b.config()).LINK);
	assert.equal(bLink.searchParams.get('sni'),'b.test');
	assert.equal(bLink.searchParams.get('host'),'b.test');
	const wrong=await b.admin('config.json',JSON.stringify(await a.config()));
	assert.equal(wrong.status,409);
	assert.equal((await b.admin('init')).status,200);
	assert.deepEqual((await a.config()).HOSTS,['one.test','two.test']);
	assert.equal((await a.admin('init')).status,200);
	assert.deepEqual((await a.config()).HOSTS,['a.test']);
});
test('manual domain normalization, invalid input, clearing and automatic fallback',async()=>{
	const {project}=fixture();
	const app=project('panel.test');
	await app.setup('https://One.test:443/, TWO.test.,one.test');
	await assertDomains(app,['one.test','two.test']);
	const cfg=await app.config();
	const bad=await app.admin('config.json',JSON.stringify({...cfg,HOSTS:['one.test','invalid@evil.test']}));
	assert.equal(bad.status,400);
	assert.deepEqual((await app.config()).HOSTS,['one.test','two.test']);
	await app.save({...cfg,HOSTS:[]});
	await assertDomains(app,['panel.test']);
	const entries=(await app.sub('target=mixed')).trim().split('\n');
	for(const entry of entries){
		const url=new URL(entry);
		assert.equal(url.searchParams.get('sni'),'panel.test');
		assert.equal(url.searchParams.get('host'),'panel.test');
	}
});
test('project ID groups aliases while automatic names follow the request; IDs separate the same hostname',async()=>{
	const {project}=fixture();
	const a=project('alpha.test',{PROJECT_ID:'group'});
	const b=project('beta.test',{PROJECT_ID:'group'});
	const c=project('alpha.test',{PROJECT_ID:'other'});
	await a.setup([]);
	await assertDomains(b,['beta.test']);
	await a.setup(['one.test','two.test']);
	await assertDomains(b,['one.test','two.test']);
	assert.deepEqual((await c.config()).HOSTS,['alpha.test']);
});
test('legacy migration checks owner and UUID; ignores stale singleton on the matching project',async()=>{
	const {project}=fixture({'config.json':JSON.stringify({HOST:'old.test',UUID:id,HOSTS:['old.test','two.test'],PATH:'/saved'})});
	assert.deepEqual((await project('old.test').config()).HOSTS,['old.test','two.test']);
	assert.equal((await project('old.test').config()).PATH,'/saved');
	assert.equal((await project('old.test',{UUID:'22222222-2222-4222-8222-222222222222'}).config()).PATH,'/');
	const changed=fixture({'config.json':JSON.stringify({HOST:'new.test',UUID:id,HOSTS:['old.test']})});
	assert.deepEqual((await changed.project('new.test').config()).HOSTS,['new.test']);
});
test('explicit environment mode, multi-host and token binding',async()=>{
	const {project}=fixture();
	const app=project('panel.test',{HOST:'a.test,b.test'});
	await app.setup([]);
	await assertDomains(app,['a.test','b.test']);
	const auto=project('panel.test',{HOST:'a.test,b.test',HOST_MODE:'auto'});
	await assertDomains(auto,['panel.test']);
	const manual=project('panel.test',{HOST:'manual.test',HOST_MODE:'manual'});
	await assertDomains(manual,['manual.test']);
	const redir=await project('panel.test',{KEY:'test-key',HOST:'old.test'}).request('/test-key?clash&native=1');
	assert.equal(redir.status,302);
	assert.equal((await app.request(redir.headers.get('location'))).status,200);
});
test('saving unrelated panel fields never pins an environment override or alters ECH',async()=>{
	const {project}=fixture();
	const panel=project('panel.test');
	await panel.setup(['a.test','b.test']);
	const override=project('panel.test',{HOST:'c.test,d.test'});
	const cfg=await override.config();
	assert.deepEqual(cfg.HOSTS,['c.test','d.test']);
	await override.save({...cfg,ECH:true,ECHConfig:{SNI:'dns.test',DNS:'https://dns.test/query'}});
	await assertDomains(panel,['a.test','b.test']);
	const proxy=parse(await panel.sub('clash&native=0')).proxies[0];
	assert.equal(proxy['ech-opts']['query-server-name'],'dns.test');
	assert.notEqual(proxy.servername,proxy['ech-opts']['query-server-name']);
});
