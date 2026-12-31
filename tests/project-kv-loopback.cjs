// Local workerd + Miniflare KV. Two request domains, one binding, no external requests.
const {Miniflare}=require('miniflare');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {parse}=require('yaml');
const file=process.argv[2] || '_worker.js';
const uuid='01234567-89ab-4cde-8012-3456789abcde';
async function run(date) {
	const env={KV:{type:'kv',id:'shared'}};
	for(const [key,value] of Object.entries({UUID:uuid,ADMIN:'test',KEY:'sample',OFF_LOG:'1'})){
		env[key]={type:'text',value};
	}
	const app=new Miniflare({cf:false,host:'127.0.0.1',workers:[{
		config:{name:'test',env,compatibilityDate:date,manifest:{mainModule:'_worker.js',
			modules:{'_worker.js':{type:'esm',contents:fs.readFileSync(file,'utf8')}}}},
		dev:{outboundService:{type:'fetcher',handler:async()=>new Response(null,{status:503})}}
	}]});
	try {
		const kv=await app.getKVNamespace('KV');
		const stale=JSON.stringify({UUID:uuid,HOST:'stale.test',HOSTS:['stale.test','alias.test']});
		await kv.put('config.json',stale);
		async function check(domain,list,ip) {
			const send=(path,options={})=>app.dispatchFetch('https://'+domain+path,{cf:{colo:'TEST'},redirect:'manual',...options});
			const login=await send('/login',{method:'POST',body:'password=test'});
			const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
			const cfg=await (await send('/admin/config.json',{headers})).json();
			assert.deepEqual(cfg.HOSTS,[domain]);
			cfg.优选订阅生成.本地IP库.随机IP=false;
			if(list)cfg.HOSTS=list;
			const save=async (path,body)=>assert.equal((await send(path,{headers,method:'POST',body})).status,200);
			await save('/admin/config.json',JSON.stringify(cfg));
			await save('/admin/ADD.txt',ip+':443#first\n192.0.2.99:443#second');
			const link=await send('/sample?clash&native=1');
			assert.equal(link.status,302);
			return async()=>{
				const res=await send(link.headers.get('location'));
				assert.equal(res.status,200);
				const proxies=parse(await res.text()).proxies;
				assert.equal(proxies[0].server,ip);
				assert.deepEqual(proxies.map(p=>p.servername),list||[domain,domain]);
				for(const p of proxies)assert.equal(p.servername,p['ws-opts'].headers.Host);
			};
		}
		const verify=await Promise.all([check('app-a.test',null,'192.0.2.1'),
			check('app-b.test',['one.test','two.test'],'192.0.2.2')]);
		await Promise.all(verify.map(test=>test()));
		assert.equal(await kv.get('config.json'),stale);
		assert.equal(await kv.get('ADD.txt'),null);
		console.log(file,date,'shared KV isolation OK');
	} finally {await app.dispose()}
}
run('2025-11-04').then(()=>run('2026-12-15')).catch(err=>{console.error(err);process.exitCode=1});
