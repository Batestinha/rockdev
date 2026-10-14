// Real browser UI and production SQL against a disposable, unpublished PostGIS.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {join,resolve,extname} from 'node:path';
import {chromium,firefox,_android} from 'playwright-core';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','platform','credentials'])assert.equal(resolve(args[key]),args[key]);
assert.equal(args.database,'rockdev-lifecycle-db-20261014');
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555';
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const runnerCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const sourceCommit=process.env.ROCKDEV_TEST_SOURCE_COMMIT??runnerCommit;
assert.equal(execFileSync('git',['diff','--name-only',sourceCommit,runnerCommit,'--','apps','services','packages','db'],{cwd:root,encoding:'utf8'}).trim(),'');
const report={browser:args.browser,sourceCommit,runnerCommit,checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,...(detail?{detail}:{})});console.log(JSON.stringify({check:name,passed:true}));};
let context,device,webdriver,page,server,port,authenticated=false,stage='launch';
async function until(fn,ms=45000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){
  // This task installed this dedicated package; never clear the user's Chrome.
  const ownership=JSON.parse(await readFile(resolve(args.runtime,'../waydroid-resources.json'),'utf8'));
  assert(ownership.owner==='rockdev-lifecycle-3d-20261014'&&ownership.serial===serial&&ownership.packagesInitiallyAbsent.includes('org.chromium.chrome'));
  assert.equal(spawnSync('adb',['-s',serial,'shell','pm','clear','org.chromium.chrome']).status,0);
  assert.equal(spawnSync('adb',['-s',serial,'shell','pm','grant','org.chromium.chrome','android.permission.POST_NOTIFICATIONS']).status,0);
  device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',hasTouch:true,args:['--no-first-run','--disable-fre'],timeout:45000});page=await context.newPage();}
 else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{headless:false,viewport:{width:1366,height:900},locale:'en-US',...(args.browser==='desktop-chromium'?{executablePath:'/home/sidecar/.local/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']}: {})});page=context.pages()[0]??await context.newPage();}
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;
 const session=await page.evaluate(async()=>{const r=await fetch('/api/v5/rockdev/workspace-bootstrap');return {status:r.status,body:await r.json(),userAgent:navigator.userAgent};});
 assert.equal(session.status,200);assert(session.body.capabilities.canAdmin);report.userAgent=session.userAgent;record(stage);
 let result,partial=false;const requests=[];
 server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://fixture.invalid'),path=url.pathname;
  const json=(data,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
  if(path==='/__validation'){
   res.writeHead(200,{'content-type':'text/html'});res.end(`<!doctype html><html><body><h1>Isolated scanner lifecycle verification</h1><button data-run onclick="this.disabled=true;fetch('/__validation/postgis',{method:'POST'}).then(r=>r.json()).then(r=>{window.validation=r;document.querySelector('pre').textContent=JSON.stringify(r,null,2)})">Run checks</button><pre></pre></body></html>`);return;
  }
  if(path==='/__validation/postgis'){
   const info=JSON.parse(execFileSync('docker',['inspect',args.database,'--format','{{json .}}'],{encoding:'utf8'}));
   assert.equal(info.Config.Labels['task.owner'],'rockdev-lifecycle-3d-20261014');assert.equal(info.HostConfig.NetworkMode,'none');
   const child=spawn('sudo',['-n','env','TSX_DISABLE_CACHE=1','nsenter','--target',String(info.State.Pid),'--net',process.execPath,
    '--import',join(root,'node_modules/tsx/dist/loader.mjs'),join(root,'scripts/tests/scanning-lifecycle-postgis.mjs')],{stdio:['ignore','pipe','pipe']});
   let output='',errors='';child.stdout.on('data',b=>{output+=b;if(output.length>8*1024**2)child.kill();});child.stderr.on('data',b=>{errors+=b;if(errors.length>1024**2)child.kill();});
   const timer=setTimeout(()=>child.kill(),180000);await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);
   try{result=JSON.parse(output.trim());}catch{result={passed:false,error:errors.slice(-4000)||output.slice(-4000)};}
   if(result.passed){
    const runtimeCheck=spawnSync(process.execPath,['--import','tsx',join(root,'scripts/tests/pipeline-runtime.mjs')],
     {cwd:root,encoding:'utf8',env:{...process.env,TMPDIR:runtime,TSX_DISABLE_CACHE:'1'},timeout:60000,maxBuffer:2*1024**2});
    let checked;try{checked=JSON.parse(runtimeCheck.stdout);}catch{checked={passed:false,error:runtimeCheck.stderr.slice(-2000)};}
    if(runtimeCheck.status!==0||!checked.passed)result={...result,passed:false,error:checked.error};
    else result.checks.push(...checked.checks);
   }
   json(result);return;
  }
  if(path==='/api/v1/auth/session'){json({authenticated:true,user:{id:'118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b',displayName:'Isolated member'},capabilities:{workspaceAdministration:null,topomareAdministration:false,startupAdministration:false,authenticationAdministration:null}});return;}
  if(path==='/api/v1/me/applications'){json({applications:[{key:'rockdev',label:'RockDev',launchUrl:'https://rockdev.topomare.de',sortOrder:1,autoRedirectEligible:false}]});return;}
  if(path.startsWith('/api/v1/hub/activity')){
   requests.push(url.search);
   const sources=['rockdev','climbing-ingest','catalog','server'].map(source=>({source,availability:partial&&source==='catalog'?'unavailable':'current',observedAt:new Date().toISOString()}));
   if(path!=='/api/v1/hub/activity'){
    const id=decodeURIComponent(path.split('/').at(-1));
    const task=[...result.snapshots.paused.tasks,result.snapshots.retired].find(t=>t.id===id)??result.snapshots.retired;
    json({task,sources});return;
   }
   let tasks=url.searchParams.get('view')==='history'?[result.snapshots.retired]:result.snapshots.paused.tasks;
   if(url.searchParams.get('q'))tasks=tasks.filter(t=>t.title.toLowerCase().includes(url.searchParams.get('q').toLowerCase()));
   json({observedAt:new Date().toISOString(),sources,tasks,counts:result.snapshots.paused.counts,nextCursor:null});return;
  }
  if(path.startsWith('/api/')){json({error:'fixture_endpoint_unavailable'},404);return;}
  if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
  const file=resolve(args.platform,path.startsWith('/assets/')?'.'+path:'index.html');assert(file.startsWith(args.platform+'/'));
  const data=await readFile(file);res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]??'application/octet-stream'});res.end(data);
 }catch(error){res.writeHead(500);res.end(String(error));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
 await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,database:args.database,serial:args.browser.startsWith('waydroid')?serial:null}));
 if(args.browser.startsWith('waydroid'))assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
 stage='isolated-postgis';await page.goto('http://127.0.0.1:'+port+'/__validation');await page.locator('[data-run]').click();
 await until(()=>page.evaluate(()=>Boolean(window.validation)),190000);
 const validation=await page.evaluate(()=>window.validation);await writeFile(join(args.output,'postgis.json'),JSON.stringify(validation,null,2)+'\n');assert(validation?.passed,JSON.stringify(validation));record(stage,{checks:validation.checks});
 await page.evaluate(()=>{localStorage.setItem('topomare-hub-language','en');localStorage.setItem('topomare-hub-theme','dark');});
 stage='named-request-ui';await page.goto('http://127.0.0.1:'+port+'/activity?view=active');
 await until(()=>page.evaluate(()=>document.querySelectorAll('.activity-task-title').length===2));
 assert(await page.evaluate(()=>document.body.innerText.includes('Praia fixture')&&document.body.innerText.includes('Paused')&&!document.body.innerText.includes('Source acquisition')));record(stage);
 await page.locator('.activity-task-title').first().click();
 stage='request-details';await until(()=>page.evaluate(()=>document.querySelector('.ant-drawer-body')?.innerText.includes('Cell outcomes')));
 assert(await page.evaluate(()=>[...document.querySelectorAll('.ant-drawer-body a')].some(a=>a.href.includes('scanRequest=')&&a.href.includes('discoveryView=scans'))));
 assert(await page.evaluate(()=>document.querySelector('.ant-drawer-body').innerText.includes('Resume the scan queue in RockDev')));
 await page.screenshot({path:join(args.output,'request-details.png')});record(stage);
 await page.locator('.ant-drawer-close').click();
 await until(()=>page.evaluate(()=>!document.querySelector('.ant-drawer-open')));
 await page.evaluate(()=>{window.fixtureInputs=[];for(const type of ['pointerdown','pointerup','click','touchstart'])document.addEventListener(type,e=>window.fixtureInputs.push({type,tag:e.target.tagName,role:e.target.getAttribute('role'),text:e.target.textContent.slice(0,80)}),true);
  document.querySelector('[data-node-key="history"] [role="tab"]').scrollIntoView({block:'center',inline:'center'});});
 await page.waitForTimeout(400);
 if(args.browser==='waydroid-chromium')await page.locator('[data-node-key="history"] [role="tab"]').tap();
 else await page.locator('[data-node-key="history"] [role="tab"]').click();
 stage='history-period';await until(()=>page.evaluate(()=>!!document.querySelector('[aria-label="History period"]')));
 await page.locator('div.ant-select[aria-label="History period"] .ant-select-selector').click();
 const clickText=async text=>{await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="'+text+'"]').click();};
 await clickText('Last 7 days');await until(()=>Promise.resolve(requests.some(q=>q.includes('since='))));
 await until(()=>page.evaluate(()=>document.body.innerText.includes('Superseded')));record(stage);
 await page.screenshot({path:join(args.output,'history.png')});
 await page.locator('div.ant-select[aria-label="History period"] .ant-select-selector').click();await clickText('Last 30 days');
 await until(()=>Promise.resolve(requests.some(q=>{const since=new URLSearchParams(q).get('since');return since&&Date.now()-Date.parse(since)>29*86400000;})));record('thirty-day-history');
 partial=true;stage='partial-source';await page.goto('http://127.0.0.1:'+port+'/activity?view=active');
 await until(()=>page.evaluate(()=>document.body.innerText.includes('Some activity sources are unavailable')));
 assert(await page.evaluate(()=>document.querySelectorAll('.activity-task-title').length===2));record(stage);partial=false;

 stage='portuguese-light';await page.locator('.theme-picker .ant-select-selector').click();await clickText('Light');
 await page.locator('.language-picker .ant-select-selector').click();await clickText('Português');
 await until(()=>page.evaluate(()=>document.body.innerText.includes('Pausado')||document.body.innerText.includes('Em pausa')));
 await page.screenshot({path:join(args.output,'paused-pt-light.png')});record(stage);
 const layout=await page.evaluate(()=>({width:innerWidth,contentWidth:document.documentElement.scrollWidth}));assert(layout.contentWidth<=layout.width+1);record('reflow',layout);
 report.passed=true;
}catch(error){report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,6500);report.stage=stage;process.exitCode=1;
 if(stage==='machine-login')report.loginStructure=await page?.evaluate(()=>({origin:location.origin,path:location.pathname,title:document.title,
  username:!!document.querySelector('#username'),mfa:!!document.querySelector('#topomare-mfa-code'),canvas:!!document.querySelector('canvas'),
  signIn:!!document.querySelector('a[href*="/auth/login"]'),errorTitle:document.querySelector('.ant-result-title')?.textContent})).catch(()=>({unavailable:true}));
 if(authenticated){report.fixtureInputs=await page?.evaluate(()=>window.fixtureInputs).catch(()=>undefined);await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}}
finally{
 if(context)await Promise.race([context.close().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,15000))]);if(webdriver)await webdriver.close().catch(()=>{});if(device)await device.close().catch(()=>{});
 if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);
