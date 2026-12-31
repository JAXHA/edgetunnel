// Offline report from saved BENCH_RAW=1 logs. Only Node.js built-ins are required.
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const { summarize, percentile } = require('./loopback-metrics.cjs');
const rows = readFileSync(process.argv[2] || 'loopback-audit.jsonl','utf8')
	.replace(/^\uFEFF/,'').trim().split(/\r?\n/).map(line=>JSON.parse(line));
assert(rows.length>0 && rows.length%2===0,'Expected one raw and one summary line per group');
const results=[];
for(let i=0;i<rows.length;i+=2){
	const raw=rows[i], meta=rows[i+1];
	const {samples,protocol,ref}=raw;
	assert.equal(protocol,meta.protocol);
	assert.equal(ref,meta.ref);
	assert.equal(samples.length,meta.rounds);
	const bytes=meta.mib*1048576;
	const audit=summarize(samples,bytes+2,bytes+130);
	assert.deepEqual(audit,meta.audit,'Raw and summarized socket statistics differ');
	const ok=samples.filter(s=>!s.error);
	const p=(key,q=.5)=>percentile(ok.map(s=>s[key]),q);
	for(const [field,input] of Object.entries({firstMs:'first',upMbps:'up',downMbps:'down',downloadBodyMbps:'downloadBody',ackMs:'ack'})){
		assert.equal(p(input),meta[field],field+' differs from raw samples');
	}
	assert.equal(p('first',.95),meta.firstP95);
	results.push(meta);
}
const total=key=>results.reduce((n,row)=>n+row.audit[key],0);
const show=n=>Number.isFinite(n)?n.toFixed(2):'—';
console.log('# 本地传输对照记录\n');
console.log('共 '+total('passed')+' 次完成，'+total('failed')+' 次失败。目标端接受 '+total('connections')+' 条 TCP 连接，其中 '+total('silent')+' 条没有读写应用数据。共关闭 '+total('closed')+' 条，测试器强制关闭 '+total('forcedCloses')+' 条，套接字错误 '+total('socketErrors')+' 次，字节数异常 '+total('byteMismatches')+' 次。\n');
console.log('## 传输速度\n');
console.log('每个方向的数据量以 MiB 计，每组预热一轮后交替测试。首字节从入口连接就绪、发出请求到收到首个有效字节，单位 ms。速率使用 Mbps。下载总速率包含等待目标响应的时间，正文速率从首批正文到达开始计算。上传截止于目标端收齐并校验全部内容。除 P95 外均取 P50。\n');
console.log('|版本|协议|MiB|轮数|首字节|首字节 P95|下载总速率|正文速率|上传|');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|');
for(const r of results){
	console.log('|'+[r.ref,r.protocol,r.mib,r.rounds,...[r.firstMs,r.firstP95,r.downMbps,r.downloadBodyMbps,r.upMbps].map(show)].join('|')+'|');
}
console.log('\n## 连接与资源\n');
console.log('连接数按本机目标服务实际接受的 TCP 连接计，空连接指收发字节均为 0。活跃时长为有应用数据连接从接受到关闭的 P50。CPU 是同一协议轮次内独立 workerd 进程消耗的 CPU 总时间除以该版本试验数，包含空闲期后台工作。内存是该进程在整组试验开始和结束时的驻留集，单位 MiB。两次快照不能代表峰值或证明内存泄漏。\n');
console.log('|版本|协议|连接|空连接|已关闭|活跃时长 ms|平均 CPU ms|起始内存|结束内存|');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|');
for(const {ref,protocol,audit:a,workerd:w} of results){
	console.log('|'+[ref,protocol,a.connections,a.silent,a.closed,show(a.activeLifeP50Ms),show(w?.cpuMsPerAttempt),show(w?.rssBeginMiB),show(w?.rssEndMiB)].join('|')+'|');
}
console.log('\n## 适用范围\n');
console.log('测试只在本机回环进行。每轮依次测试小响应、下载、上传，使用固定大小的随机数据。相同的双向数据量由测试设计决定。WS 走本地 WebSocket，XHTTP 和 gRPC 走本地 HTTP 流，未覆盖公网路由、TLS、HTTP/2 或真实客户端。Windows 计时器粒度会放大等待差异。结果仅供程序回归比较，不能推断公网带宽或平台处置原因。');
