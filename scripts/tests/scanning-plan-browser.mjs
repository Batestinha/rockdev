// Explicit, bounded development UI proof. No live services or browser accounts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join,isAbsolute} from 'node:path';
import {build} from 'esbuild';
import {ScanningPlanSchema} from '../../packages/contracts/src/rockdev-scanning-plan.ts';
const output=process.argv[2];assert(output&&isAbsolute(output),'Provide a new absolute proof directory');
await mkdir(output,{recursive:true,mode:0o700});
const root=resolve(import.meta.dirname,'../..'),staticRoot=await mkdtemp(join(output,'static-'));
await build({absWorkingDir:root,entryPoints:['apps/rockdev-web/test/browser-scanning-plan.tsx'],bundle:true,format:'esm',platform:'browser',
  jsx:'automatic',target:'es2022',outfile:join(staticRoot,'fixture.js'),define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  alias:{'@topomare/rockdev-contracts':join(root,'packages/contracts/src/index.ts'),
    '@topomare/rockdev-web-ui':join(root,'packages/web-ui/src/index.ts'),
    '@topomare/rockdev-map-delivery':join(root,'packages/map-delivery/src/index.ts'),
    '@topomare/rockdev-pixel-decoder':join(root,'packages/pixel-decoder/src/index.ts')}});
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Fixture scanning plan',origin:[-9.04,38.47],manual:{},requiredModalities:['LIDAR'],stages:[
  {id:id(1),parentId:null,name:'Expansion',kind:'GROUP',enabled:true,outward:true},
  {id:id(2),parentId:id(1),name:'Protected',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
  {id:id(3),parentId:id(1),name:'Remaining',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
]});
const counts={total:10,resolved:2,scanned:1,skipped:1,unavailable:0,blocked:0,partial:1,excludedSquareMetres:256};
let preview,revision=1,paused=true,highWater=3,readThrough=0;
const readIds=new Set(),requests=[],checks=[],errors=[];
const notification=n=>({sequence:n,id:id(20+n),executionId:id(10),stageId:id(2),manualRequestId:null,name:n===4?'New arrival':n===1?'Oldest stage':`Stage ${n}`,
  completedAt:'2026-09-20T12:00:00Z',counts,paused:true,pauseGeneration:1,read:n<=readThrough||readIds.has(id(20+n)),href:'/?view=map&scanningStage='+id(2)});
function response(path,body){
  if(path.pathname==='/api/health/live')return {status:'ok'};
  if(path.pathname==='/platform-api/v1/auth/session')return {authenticated:true,user:{id:id(99),displayName:'Isolated browser fixture'}};
  if(path.pathname==='/api/v1/rockdev/scanning-plan')return {schemaVersion:1,revision,executionId:id(10),paused,pauseGeneration:1,
    preview:{revision:preview?2:1,plan:preview??plan,state:'READY',total:10,evaluated:10,assigned:10,overlaps:2,unresolved:0,partial:1,fullyExcluded:0,excludedSquareMetres:256,sha256:'a'.repeat(64),failure:null},
    stages:plan.stages.map((s,i)=>({...counts,...s,ordinal:i,state:i===1?'ACTIVE':'WAITING',completedAt:null})).map(({selector,rules,outward,...s})=>s),diagnostics:[],manualBatches:[]};
  if(path.pathname==='/api/v5/rockdev/detector/priorities/regions')return [];
  if(path.pathname==='/api/v1/rockdev/scanning-plan/preview'){preview=ScanningPlanSchema.parse(body.plan);assert.equal(body.expectedRevision,revision);return {revision:2};}
  if(path.pathname==='/api/v1/rockdev/scanning-plan/apply'){assert.equal(body.expectedRevision,revision);assert.equal(body.previewRevision,2);plan=preview;revision=2;return {executionId:id(10),revision};}
  if(path.pathname==='/api/v1/rockdev/scanning-plan/resume'){assert.equal(body.expectedGeneration,1);paused=false;return {paused:false};}
  if(path.pathname==='/api/v1/rockdev/notifications'){
    const all=Array.from({length:highWater},(_,i)=>notification(highWater-i)),before=Number(path.searchParams.get('before')??999),items=all.filter(n=>n.sequence<before).slice(0,2);
    return {items,unread:all.filter(n=>!n.read).length,highWater,nextBefore:all.some(n=>n.sequence<items.at(-1)?.sequence)?items.at(-1).sequence:null};
  }
  if(path.pathname==='/api/v1/rockdev/notifications/read'){
    if(body.throughSequence!==undefined)readThrough=Math.max(readThrough,body.throughSequence);
    for(const value of body.ids??[])readIds.add(value);return {read:true};
  }
  throw Error('Unexpected fixture request '+path.pathname);
}
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://127.0.0.1');
    if(path.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
    if(path.pathname.startsWith('/api/')||path.pathname.startsWith('/platform-api/')){
      let body='';for await(const chunk of req){body+=chunk;if(body.length>1024**2)throw Error('Fixture request budget exceeded');}
      const payload=body?JSON.parse(body):undefined;requests.push({path:path.pathname,query:path.search,body:payload});assert(requests.length<200);
      const result=JSON.stringify(response(path,payload));res.writeHead(200,{'content-type':'application/json'});res.end(result);return;
    }
    if(path.pathname==='/'){res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');return;}
    assert(['/fixture.js','/fixture.css'].includes(path.pathname),'Unexpected static fixture request '+path.pathname);const bytes=await readFile(join(staticRoot,path.pathname.slice(1)));
    res.writeHead(200,{'content-type':path.pathname.endsWith('.js')?'text/javascript':'text/css'});res.end(bytes);
  }catch(e){errors.push(String(e));console.error(String(e));if(!res.headersSent)res.writeHead(500);res.end('Fixture error');}
});
server.listen(0,'127.0.0.1');await once(server,'listening');const base=`http://127.0.0.1:${server.address().port}`;
const profile=await mkdtemp(join(output,'chromium-'));
const browser=spawn('/usr/lib64/chromium-browser/chromium-browser',['--headless=new','--no-sandbox','--disable-dev-shm-usage',
  '--disable-background-networking','--disable-component-update','--no-first-run','--disable-sync',`--user-data-dir=${profile}`,'--remote-debugging-port=0','about:blank'],{stdio:['ignore','ignore','pipe']});
let socket,sequence=0,log='';const pending=new Map();browser.stderr.on('data',chunk=>{log=(log+chunk).slice(-16000);});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(work){const end=Date.now()+20000;while(Date.now()<end){const value=await work();if(value)return value;await delay(100);}throw Error('Browser assertion timed out');}
async function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},20000);pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject});socket.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
const button=text=>evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)throw Error('Unavailable button');b.click();return true;})()`);
try{
  const address=await until(()=>/DevTools listening on (ws:\/\/\S+)/u.exec(log)?.[1]);
  const port=new URL(address).port,targets=await fetch(`http://127.0.0.1:${port}/json`).then(r=>r.json());
  socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await once(socket,'open');
  socket.addEventListener('message',event=>{const data=JSON.parse(event.data);if(data.id){const item=pending.get(data.id);pending.delete(data.id);if(data.error)item?.reject(Error(data.error.message));else item?.resolve(data.result);}
    if(data.method==='Runtime.exceptionThrown')errors.push(JSON.stringify(data.params.exceptionDetails));});
  await cdp('Runtime.enable');await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*']});await cdp('Page.enable');
  await cdp('Page.navigate',{url:base});
  await until(()=>evaluate(`document.querySelectorAll('input[aria-label="Stage name"]').length===3`));
  assert(await evaluate(`document.body.textContent.includes('LiDAR terrain')&&!document.querySelector('[aria-label="Required scans"]')`));
  checks.push('scanning plan offers LiDAR only with no image scanner choice');
  assert(await evaluate(`document.body.textContent.includes('Explicit manual selections')`));
  await evaluate(`document.querySelector('[aria-label="Move Remaining up"]').click()`);await button('Add group');
  await until(()=>evaluate(`document.querySelectorAll('input[aria-label="Stage name"]').length===4`));
  await evaluate(`document.querySelector('[aria-label="Move explicit manual selections down"]').click()`);
  await until(()=>evaluate(`document.querySelector('[aria-label="Explicit manual selections"]').getBoundingClientRect().top>document.getElementById('scanning-stage-${id(1)}').getBoundingClientRect().bottom-1`));
  await evaluate(`document.querySelector('[aria-label="Move explicit manual selections down"]').click()`);
  assert(await evaluate(`document.querySelector('[aria-label="Move explicit manual selections down"]').disabled`));
  await evaluate(`document.querySelector('[aria-label="Move explicit manual selections up"]').click()`);
  await evaluate(`document.querySelector('[aria-label="Enable Protected"]').click()`);
  await button('Preview plan');await until(()=>requests.some(r=>r.path.endsWith('/preview')));
  assert.equal(preview.stages.find(s=>s.id===id(2)).enabled,false);assert.equal(preview.stages.find(s=>s.id===id(3)).parentId,id(1));
  assert(preview.stages.indexOf(preview.stages.find(s=>s.id===id(3)))<preview.stages.indexOf(preview.stages.find(s=>s.id===id(2))));
  assert.equal(preview.stages.at(-1).pauseAfterCompletion,true);checks.push('reordered nested stages, enable toggle, added group and default pause reach the validated preview');
  assert.equal(preview.manual.afterStageId,id(1));checks.push('manual selections move between groups and their position reaches the validated preview');
  await until(()=>evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Apply this preview'&&!b.disabled)`));
  await evaluate(`document.querySelector('[aria-label="Enable Protected"]').click()`);
  assert(await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Apply this preview').disabled`));checks.push('edits invalidate the previous preview');
  await evaluate(`document.querySelector('[aria-label^="Notifications,"]').click()`);
  await until(()=>evaluate(`document.body.textContent.includes('Stage 3 completed')`));await button('Older notifications');
  await until(()=>evaluate(`document.body.textContent.includes('Oldest stage completed')`));
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);await delay(200);
  assert(await evaluate(`document.body.textContent.includes('Oldest stage completed')`));assert(requests.some(r=>r.query==='?before=2'));checks.push('older inbox page survives refresh on return');
  await button('Latest notifications');await until(()=>evaluate(`document.body.textContent.includes('Stage 3 completed')`));
  highWater=4;await button('Mark all read');await until(()=>requests.some(r=>r.path.endsWith('/read')));
  assert.equal(readThrough,3);await until(()=>evaluate(`document.querySelector('[aria-label="Notifications, 1 unread"]')!==null`));checks.push('mark-all-read preserves a notification arriving after the displayed watermark');
  await button('Resume progression');await until(()=>!paused);checks.push('administrator resumes the current pause generation');
  await evaluate('window.scanningFixture.setAdmin(false)');await delay(100);
  assert(await evaluate(`![...document.querySelectorAll('button')].some(b=>b.textContent==='Resume progression')`));checks.push('viewer has no actionable resume control');
  await cdp('Page.reload');await until(()=>evaluate(`document.querySelector('[aria-label="Notifications, 1 unread"]')!==null`));checks.push('inbox read state survives a fresh page');
  assert.deepEqual(errors,[]);await writeFile(join(output,'proof.json'),JSON.stringify({checks,requestCount:requests.length,errors},null,2));
  console.log(JSON.stringify({checks,requestCount:requests.length}));
}catch(error){
  await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),checks,requests,errors,html:socket?await evaluate('document.body.innerHTML').catch(()=>null):null},null,2));throw error;
}finally{socket?.close();browser.kill('SIGTERM');await Promise.race([once(browser,'exit'),delay(3000)]);if(browser.exitCode===null)browser.kill('SIGKILL');server.close();}
