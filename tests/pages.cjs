// Run after node scripts/build.mjs. Uses workerd directly through Miniflare 5.
const { Miniflare } = require('miniflare');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { parse } = require('yaml');
const file = process.argv[2] || 'dist/_worker.js';
const contents = readFileSync(file, 'utf8');
const UUID = '01234567-89ab-4cde-8012-3456789abcde';
async function run(compatibilityDate) {
	const env = { KV: {type:'kv', id:'testkv'} };
	for (const [key,value] of Object.entries({ADMIN:'sample',UUID,KEY:'testsub',OFF_LOG:'1'})) {
		env[key] = {type:'text',value};
	}
	const mf = new Miniflare({cf:false,host:'127.0.0.1',workers:[{
		config:{name:'edge',compatibilityDate,env,manifest:{
			mainModule:'_worker.js',modules:{'_worker.js':{type:'esm',contents}}
		}},
		dev:{outboundService:{type:'fetcher',handler:async()=>new Response(null,{status:503})}}
	}]});
	try {
		const dispatch = (path, options={}) => mf.dispatchFetch('https://edge.test'+path,{cf:{colo:'TEST'},redirect:'manual',...options});
		const version = await dispatch('/version?uuid='+UUID);
		assert.equal(version.status,200);
		const kv = await mf.getKVNamespace('KV');
		await kv.put('config.json',JSON.stringify({优选订阅生成:{本地IP库:{随机IP:false}}}));
		await kv.put('ADD.txt','192.0.2.1:443#A\n192.0.2.2:443#A');
		const redirect = await dispatch('/testsub?clash&native=1&xhttp=1');
		assert.equal(redirect.status,302);
		const result = await dispatch(redirect.headers.get('location'));
		assert.equal(result.status,200);
		const {proxies} = parse(await result.text());
		assert.equal(proxies.length,2);
		assert.equal(proxies[0].network,'xhttp');
		assert.equal(proxies[0].uuid,UUID);
		const login = await dispatch('/login',{method:'POST',body:'password=sample'});
		assert.equal(login.status,200);
		const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
		const saved = await dispatch('/admin/ADD.txt',{headers});
		assert.equal(saved.status,200);
		assert.equal(await saved.text(),await kv.get('ADD.txt'));
		assert.equal((await dispatch('/admin/config.json',{headers})).status,200);
		assert.equal(await kv.get('cf.json'),null);
		assert.equal(await kv.get('tg.json'),null);
		console.log(file,compatibilityDate,'OK');
	} finally { await mf.dispose(); }
}
run('2025-11-04').then(()=>run('2026-12-15')).catch(e=>{console.error(e);process.exitCode=1});
