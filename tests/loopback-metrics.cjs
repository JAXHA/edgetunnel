// Observer for the local test server only. No production code, headers, hostnames or payloads are logged.
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const net = require('node:net');

function percentile(values, fraction=0.5) {
	const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
	return sorted.length ? +sorted[Math.ceil(fraction*sorted.length)-1].toFixed(3) : null;
}

// Each trial gets a fresh listener. A delayed close cannot be counted against the next request.
async function openTrial(handle) {
	const live=new Set();
	const stats={
		connections:0, silent:0, peakOpen:0, closed:0, socketErrors:0,
		forcedCloses:0, toTarget:0, fromTarget:0, lifetimesMs:[], receivedAt:0
	};
	const server=net.createServer(socket=>{
		const opened=performance.now();
		let failed=false;
		stats.connections++;
		live.add(socket);
		stats.peakOpen=Math.max(stats.peakOpen,live.size);
		socket.on('error',()=>{failed=true});
		socket.once('close',hadError=>{
			live.delete(socket);
			stats.closed++;
			stats.socketErrors+=Number(failed || hadError);
			stats.toTarget+=socket.bytesRead;
			stats.fromTarget+=socket.bytesWritten;
			if(!socket.bytesRead && !socket.bytesWritten)stats.silent++;
			else stats.lifetimesMs.push(+(performance.now()-opened).toFixed(3));
		});
		handle(socket,stats);
	});
	server.listen(0,'127.0.0.1');
	await once(server,'listening');
	const port=server.address().port;
	return {port,stats,async finish(graceMs=250){
		const onClosed=once(server,'close');
		server.close();
		const timer=setTimeout(()=>{
			for(const socket of live){
				if(!socket.destroyed){stats.forcedCloses++;socket.destroy()}
			}
		},graceMs);
		try {
			await onClosed;
			// Node may dispatch socket 'close' on the turn after server 'close'.
			await Promise.all([...live].map(s=>new Promise(resolve=>s.once('close',resolve))));
		} finally { clearTimeout(timer) }
		delete stats.receivedAt;
		return stats;
	}};
}

function summarize(rows, expectedUp, expectedDown) {
	const success=rows.filter(x=>!x.error);
	const sum=(list,k)=>list.reduce((n,x)=>n+x[k],0);
	const sent=sum(success,'toTarget');
	const received=sum(success,'fromTarget');
	return {
		passed:success.length,failed:rows.length-success.length,
		connections:sum(rows,'connections'),closed:sum(rows,'closed'),
		silent:sum(rows,'silent'),socketErrors:sum(rows,'socketErrors'),
		forcedCloses:sum(rows,'forcedCloses'),peakOpen:Math.max(0,...rows.map(r=>r.peakOpen)),
		activeLifeP50Ms:percentile(success.flatMap(r=>r.lifetimesMs)),
		successfulUpBytes:sent,successfulDownBytes:received,
		downUpRatio:sent?+(received/sent).toFixed(5):null,
		byteMismatches:success.filter(x=>x.toTarget!==expectedUp || x.fromTarget!==expectedDown).length
	};
}

// Optional Windows process counters, sampled outside each timed block. Only children of this Node PID.
function workerdCounters() {
	const result=new Map();
	if(process.platform!=='win32' || process.env.BENCH_RESOURCES!=='1')return result;
	const query=[
		"$ErrorActionPreference='Stop'",
		"$children=Get-CimInstance -ClassName Win32_Process -Filter \"ParentProcessId = "+process.pid+" AND Name = 'workerd.exe'\" -Property ProcessId",
		"foreach($child in $children) { $p=Get-Process -Id $child.ProcessId; [PSCustomObject]@{id=$p.Id; cpu=$p.TotalProcessorTime.TotalMilliseconds; rss=$p.WorkingSet64; start=$p.StartTime.ToFileTimeUtc().ToString()} | ConvertTo-Json -Compress }"
	].join('; ');
	const raw=execFileSync('pwsh',['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
		{encoding:'utf8',windowsHide:true,timeout:12000});
	for(const line of raw.trim().split(/\r?\n/).filter(Boolean)){
		const row=JSON.parse(line);
		result.set(row.id+'-'+row.start,row);
	}
	return result;
}
function resourceDelta(before,after,attempts) {
	if(!before || !after || attempts<1 || before.start!==after.start || after.cpu<before.cpu)return null;
	return {
		cpuMsPerAttempt:+((after.cpu-before.cpu)/attempts).toFixed(2),
		rssBeginMiB:+(before.rss/1048576).toFixed(2),rssEndMiB:+(after.rss/1048576).toFixed(2)
	};
}
module.exports={openTrial,summarize,percentile,workerdCounters,resourceDelta};
