import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,firefox} from 'playwright-core';

// Exercise the actual connected editor and encrypted IndexedDB journal. A held
// lease response models a checkbox click before the first focus request returns.
const root=path.resolve(import.meta.dirname,'../..');
const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';
const output=path.resolve(process.argv[2]??'/tmp/rockdev-collaborative-checkbox');
await mkdir(output,{recursive:true});
const run=await mkdtemp(path.join(output,`${engine}-`));
const actorId='11111111-1111-4111-8111-111111111111';
const problemId='22222222-2222-4222-8222-222222222222';
const field='CHARACTERISTIC_HIGHBALL';
const target={actorId,recordKind:'PROBLEM',recordId:problemId,fieldKey:field};
const initialHighball={key:'HIGHBALL',valueSchemaVersion:1,value:{}};
const landing={key:'LANDING',valueSchemaVersion:1,value:{stars:3}};
const {outputFiles}=await build({absWorkingDir:root,stdin:{contents:`
  import React from 'react';import {createRoot} from 'react-dom/client';
  import {Application} from '@topomare/ui';
  import {RockdevOfflineProvider} from './apps/rockdev-web/src/RockdevOfflineContext.tsx';
  import {CollaborativeProblemEditor} from './apps/rockdev-web/src/CollaborativeProblemEditor.tsx';
  import {saveConnectedDraft,readConnectedDraft} from './apps/rockdev-web/src/connected-draft-store.ts';
  window.drafts={saveConnectedDraft,readConnectedDraft};
  function Fixture(){const [open,setOpen]=React.useState(true);
    window.fixture={close:()=>setOpen(false)};
    return React.createElement(Application,null,React.createElement(RockdevOfflineProvider,
      {session:{authenticated:true,user:{id:'${actorId}',displayName:'Synthetic operator'}}},
      React.createElement('button',{id:'outside'},'Outside'),
      open?React.createElement(CollaborativeProblemEditor,{problem:window.problem,onActivity:()=>{}}):null));}
  createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,
  resolveDir:root,sourcefile:'collaborative-checkbox-entry.tsx',loader:'tsx'},
  bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  alias:{'@topomare/rockdev-contracts':path.join(root,'packages/contracts/src/index.ts')}});
let value,revision,writes,hold,readFailure;
let waiting=[];
const reset=()=>{value=structuredClone(initialHighball);revision=1;writes=[];hold=true;readFailure=false;waiting=[];};
reset();
const releaseFocus=()=>{hold=false;for(const send of waiting.splice(0))send();};
const fieldPath=`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/${field}`;
const server=createServer((request,response)=>{
  const send=(status,data)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(data));};
  if(request.url==='/api/health/live')return send(200,{status:'ok'});
  if(request.url==='/platform-api/v1/auth/session')return send(200,{authenticated:true,user:{id:actorId,displayName:'Synthetic operator'}});
  if(request.url==='/'){
    const problem={id:problemId,problemName:'Fixture line',gradeValue:null,description:'Keep this description',
      characteristics:[landing,...(value===null?[]:[value])]};
    response.writeHead(200,{'content-type':'text/html'});
    response.end(`<!doctype html><html><body><div id="root"></div><script>window.problem=${JSON.stringify(problem)}</script><script type="module" src="/test.js"></script></body></html>`);return;
  }
  if(request.url==='/test.js'){response.writeHead(200,{'content-type':'text/javascript'});response.end(outputFiles[0].contents);return;}
  if(request.url===fieldPath&&request.method==='GET'){
    if(readFailure)return send(503,{error:'provider_unavailable',message:'Synthetic field read unavailable'});
    return send(200,{placeId:problemId,fieldRevision:revision,value,projection:'VERIFIED'});
  }
  if(request.url===`${fieldPath}/lease`&&request.method==='POST'){
    const respond=()=>send(200,{leaseId:'55555555-5555-4555-8555-555555555555',fieldRevision:revision,
      expiresAt:new Date(Date.now()+45_000).toISOString()});
    if(hold)waiting.push(respond);else respond();return;
  }
  if(request.url?.startsWith(`${fieldPath}/lease/`)&&request.method==='DELETE')return send(200,{released:true});
  if(request.url===fieldPath&&request.method==='PATCH'){
    const parts=[];request.on('data',part=>parts.push(part));request.on('end',()=>{
      const input=JSON.parse(Buffer.concat(parts).toString('utf8'));
      if(input.expectedFieldRevision!==revision)return send(409,{error:'field_stale',message:'Newer saved value',current:{fieldRevision:revision,value}});
      writes.push(input);value=input.value;revision++;send(200,{fieldRevision:revision,projection:'PENDING'});
    });return;
  }
  response.writeHead(404);response.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const address=`http://127.0.0.1:${server.address().port}`;
const browser=await (engine==='firefox'?firefox:chromium).launch({headless:true,
  ...(engine==='chromium'?{executablePath:process.env.CHROMIUM_BINARY??'/usr/lib64/chromium-browser/chromium-browser',
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking']}: {})});
const errors=[],checks=[],requests=[];
let context,page;
const until=async(test,message)=>{for(let i=0;i<100;i++){if(test())return;await new Promise(r=>setTimeout(r,50));}assert.fail(message);};
const open=async()=>{
  await context?.close();reset();
  context=await browser.newContext({viewport:process.env.ROCKDEV_MOBILE==='true'?{width:390,height:844}:{width:1100,height:900}});
  page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  page.on('request',request=>requests.push({method:request.method(),path:new URL(request.url()).pathname}));
  await page.goto(address);await page.waitForFunction(()=>Boolean(window.drafts));
  await page.getByRole('checkbox',{name:'Highball',exact:true}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('input[type="checkbox"]')?.disabled);
};
const uncheck=async(focusInput=false)=>{
  if(focusInput)await page.getByRole('checkbox',{name:'Highball',exact:true}).focus();
  await page.getByRole('checkbox',{name:'Highball',exact:true}).uncheck();
  await until(()=>waiting.length===1,'Checkbox must request a field lease');
  assert.equal(writes.length,0);
};
const saved=async(name)=>{
  await until(()=>writes.length===1,`${name}: null removal must reach the server exactly once`);
  assert.equal(writes[0].value,null);assert.equal(writes[0].expectedFieldRevision,1);
  await page.waitForFunction(async target=>(await window.drafts.readConnectedDraft(target))===undefined,target);
  await page.reload();assert.equal(await page.getByRole('checkbox',{name:'Highball',exact:true}).isChecked(),false);
  assert.deepEqual(await page.evaluate(()=>window.problem.characteristics),[landing]);
  assert.equal(await page.locator('textarea[id$="-DESCRIPTION"]').inputValue(),'Keep this description');
  checks.push(name);
};
try{
  await open();await uncheck();releaseFocus();await saved('first click before lease response persists across reload');
  await open();await uncheck(true);await page.locator('#outside').focus();releaseFocus();await saved('immediate blur waits for initial lease and saves removal');
  await open();await uncheck(true);await page.evaluate(()=>window.fixture.close());releaseFocus();await saved('closing the editor completes the protected pending removal');
  await open();await uncheck();value={...initialHighball,value:{heightMetres:8}};revision=2;releaseFocus();
  await page.getByText('Highball changed while you were editing',{exact:true}).waitFor();
  assert.equal(writes.length,0);
  assert.equal((await page.evaluate(target=>window.drafts.readConnectedDraft(target),target)).value,null);
  await page.getByRole('button',{name:'Save my draft',exact:true}).click();
  await until(()=>writes.length===1,'Explicit conflict resolution must save the removal');
  assert.equal(writes[0].expectedFieldRevision,2);assert.equal(value,null);
  checks.push('a genuine concurrent change requires explicit review before removal');
  await open();await page.evaluate(({target})=>window.drafts.saveConnectedDraft(target,{value:null,mutationId:crypto.randomUUID()}),{target});
  await page.reload();await page.waitForFunction(()=>!document.querySelector('input[type="checkbox"]')?.disabled);
  await page.getByRole('checkbox',{name:'Highball',exact:true}).focus();await until(()=>waiting.length===1,'Recovery requests a lease');releaseFocus();
  await page.getByText('Highball changed while you were editing',{exact:true}).waitFor();assert.equal(writes.length,0);
  await page.getByRole('button',{name:'Use current',exact:true}).click();
  assert.equal(await page.getByRole('checkbox',{name:'Highball',exact:true}).isChecked(),true);
  await page.waitForFunction(async target=>(await window.drafts.readConnectedDraft(target))===undefined,target);
  checks.push('recovered draft with no base revision requires review and can be discarded');
  await open();await uncheck(true);await page.locator('#outside').focus();readFailure=true;releaseFocus();
  await page.getByText('Synthetic field read unavailable',{exact:true}).waitFor();assert.equal(writes.length,0);
  assert.equal((await page.evaluate(target=>window.drafts.readConnectedDraft(target),target)).value,null);
  checks.push('failed initial field read retains the draft without committing an unverified baseline');
  assert.deepEqual(errors,[]);
  await page.screenshot({path:path.join(run,'retained-draft.png')});
  await writeFile(path.join(run,'report.json'),JSON.stringify({passed:true,engine,mobile:process.env.ROCKDEV_MOBILE==='true',checks,errors},null,2));
  console.log(JSON.stringify({passed:true,engine,checks:checks.length,report:path.join(run,'report.json')}));
}catch(error){
  await page?.screenshot({path:path.join(run,'failure.png')}).catch(()=>{});
  await writeFile(path.join(run,'failure.json'),JSON.stringify({error:String(error),checks,errors,writes,requests},null,2));throw error;
}finally{
  releaseFocus();await context?.close();await browser.close();await new Promise(resolve=>server.close(resolve));
}
