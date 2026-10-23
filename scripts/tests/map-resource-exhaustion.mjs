// No production data or external network: exercise the actual imagery renderer
// in a digest-pinned API image under a 256 MiB / one CPU cgroup limit.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomFillSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const root=process.env.API_ROOT??'/app',require=createRequire(root+'/package.json'),Fastify=require('fastify'),sharp=require('sharp');
const {NationalTileService}=await import(root+'/packages/map-delivery/dist/index.js');
const catalog=JSON.parse(await readFile('/test/catalog.json','utf8'));
const rgba=randomFillSync(Buffer.alloc(256*256*4));for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
const png=await sharp(rgba,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
let active=0,maximum=0,reads=0,cancelled=0,mode='slow';
const service=new NationalTileService(catalog,{get:async()=>undefined,put:async()=>{}},{fetch:async()=>{
  reads++;active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,mode==='slow'?500:10));
  if(mode==='oversized')return new Response(new ReadableStream({cancel(){active--;cancelled++;}}),{headers:{'content-type':'image/png','content-length':String(100*1024**2)}});
  active--;return new Response(png,{headers:{'content-type':'image/png'}});
}});
const server=Fastify({logger:false});server.setErrorHandler((e,_q,r)=>r.code(e.status??503).send({error:e.code??'bounded_failure'}));
server.get('/tile/:x/:y',async(q,r)=>{const tile=await service.browserTile('ortofotos',catalog.catalogVersion,9,Number(q.params.x),Number(q.params.y));return r.type('image/png').send(tile.bytes);});
const origin=await server.listen({host:'127.0.0.1',port:0});
const report={kind:'rockdev-imagery-resource-exhaustion',memoryLimitMiB:256,cpuLimit:1,startedAt:new Date().toISOString(),phases:[]};
let peakRss=0;const sampler=setInterval(()=>{peakRss=Math.max(peakRss,process.memoryUsage().rss);},10);
const request=async(x,y)=>{const start=performance.now();const response=await fetch(origin+'/tile/'+x+'/'+y);let bytes=0;for await(const chunk of response.body??[])bytes+=chunk.length;return {status:response.status,bytes,ms:performance.now()-start};};
const summarize=(name,results)=>{const statuses={};for(const r of results)statuses[r.status]=(statuses[r.status]??0)+1;const value={name,requests:results.length,statuses,peakRss,upstreamMaximum:maximum,upstreamReads:reads,pending:service.pending.size,queued:service.renderQueue.length,cacheBytes:service.recentBytes};report.phases.push(value);console.log(JSON.stringify(value));return value;};
try{
  const flood=await Promise.all(Array.from({length:384},(_,i)=>request(240+i%32,190+Math.floor(i/32))));
  const first=summarize('384 simultaneous unique imagery tiles',flood);assert(first.statuses[429]>0);assert(flood.every(r=>[200,429].includes(r.status)));assert(maximum<=4);assert.equal(service.pending.size,0);assert.equal(service.renderQueue.length,0);assert(service.recentBytes<=16*1024**2);
  const before=reads;const duplicate=await Promise.all(Array.from({length:384},()=>request(300,200)));summarize('384 subscribers for one image',duplicate);assert(duplicate.every(r=>r.status===200));assert.equal(reads-before,1);
  mode='oversized';const invalid=await Promise.all(Array.from({length:64},(_,i)=>request(320+i%16,210+Math.floor(i/16))));summarize('oversized provider responses',invalid);assert(invalid.every(r=>r.status===503));assert.equal(cancelled,64);assert.equal(active,0);
  mode='recovery';const recovery=await request(400,200);summarize('recovery',[recovery]);assert.equal(recovery.status,200);assert(recovery.ms<1000);assert.equal(service.pending.size,0);assert.equal(service.activeRenders,0);
  report.cgroupMemoryPeak=Number(await readFile('/sys/fs/cgroup/memory.peak','utf8'));report.memoryEvents=await readFile('/sys/fs/cgroup/memory.events','utf8');assert(!/^oom(?:_kill)? [1-9]/mu.test(report.memoryEvents));report.peakRss=peakRss;report.passed=true;
}finally{clearInterval(sampler);await server.close();report.finishedAt=new Date().toISOString();console.log(JSON.stringify(report));}
