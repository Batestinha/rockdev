import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DiscoveryNativeRunSchema,DiscoveryPointMeasurementSchema} from '@topomare/rockdev-contracts';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {join,resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,firefox,_android} from 'playwright-core';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
assert.equal(args.database,'rockdev-rescan-replacement-db-20261013');
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555';
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,...(detail?{detail}:{})});console.log(JSON.stringify({check:name,passed:true}));};
let context,device,webdriver,page,server,port,authenticated=false,stage='launch';
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',args:['--no-first-run','--disable-fre']});page=await context.newPage();}
 else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{headless:true,viewport:{width:1366,height:900},locale:'en-US',...(args.browser==='desktop-chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}: {})});page=context.pages()[0]??await context.newPage();}
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;
 const session=await page.evaluate(async()=>{const r=await fetch('/api/v5/rockdev/workspace-bootstrap');return {status:r.status,body:await r.json(),userAgent:navigator.userAgent};});
 assert.equal(session.status,200);assert(session.body.capabilities.canAdmin);report.userAgent=session.userAgent;record(stage);
 server=createServer(async(req,res)=>{try{
  const path=new URL(req.url,'http://fixture.invalid').pathname;
  if(path==='/__validation/native'){
   const child=spawn('ssh',['strongsidecar','sudo','/usr/local/libexec/topomare-guarded-build','run','--profile','/etc/topomare/host-profile.json','--expected-growth-gib','1','--','python3','/srv/topomare-hot/apps/rockdev/release-builds/rescan-replacement-20261013/run-native.py'],{stdio:['ignore','pipe','pipe']});
   let output='',errors='';child.stdout.on('data',b=>{output+=b;if(output.length>8*1024**2)child.kill();});child.stderr.on('data',b=>{errors+=b;});
   const timer=setTimeout(()=>child.kill(),300000);await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);
   let result;try{result=JSON.parse(output.trim().split('\n').find(line=>line.startsWith('{"passed"')));}catch{result={passed:false,error:errors.slice(-4000)||output.slice(-4000)};}
   if(result.passed){
    const compatible=DiscoveryNativeRunSchema.safeParse(result.nativeRun).success&&DiscoveryPointMeasurementSchema.safeParse(result.pointMeasurement).success;
    const matches=result.implementationSha256===createHash('sha256').update(await readFile(join(root,'scripts/discover-point-cloud.py'))).digest('hex');
    result.checks.push({name:'native-production-contracts-and-source-binding',passed:compatible&&matches});result.passed&&=compatible&&matches;
   }
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));return;
  }
  if(path==='/__validation/postgis'){
   const info=JSON.parse(execFileSync('docker',['inspect',args.database,'--format','{{json .}}'],{encoding:'utf8'}));
   assert.equal(info.Config.Labels['task.owner'],'rockdev-rescan-replacement-20261013');assert.equal(info.HostConfig.NetworkMode,'none');
   const child=spawn('sudo',['-n','env','TSX_DISABLE_CACHE=1','nsenter','--target',String(info.State.Pid),'--net',process.execPath,
    '--import',join(root,'node_modules/tsx/dist/loader.mjs'),join(root,'scripts/tests/rescan-replacement-postgis.mjs')],{stdio:['ignore','pipe','pipe']});
   let output='',errors='';child.stdout.on('data',b=>{output+=b;if(output.length>8*1024**2)child.kill();});child.stderr.on('data',b=>{errors+=b;});
   const timer=setTimeout(()=>child.kill(),180000);await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);
   let result;try{result=JSON.parse(output.trim());}catch{result={passed:false,error:errors.slice(-4000)||output.slice(-4000)};}
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));return;
  }
  if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
  const file=resolve(args.fixture,'.'+path);assert(file.startsWith(args.fixture+'/'));
  const data=await readFile(file);res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(file)]??'application/octet-stream'});res.end(data);
 }catch(error){res.writeHead(500);res.end(String(error));}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
 await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,database:args.database,serial:args.browser.startsWith('waydroid')?serial:null}));
 if(args.browser.startsWith('waydroid'))assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
 const url='http://127.0.0.1:'+port+'/test/browser-rescan-replacement.html';stage='geographic-replacement';await page.goto(url);
 // Android retains localhost preference cookies across fixture ports.
 await page.locator('button[data-language="en"]').click();
 if(args.checks!=='native'){await page.locator('[data-run]').click();
 const until=Date.now()+190000;while(Date.now()<until&&!await page.evaluate(()=>Boolean(window.rescanValidation)))await page.waitForTimeout(250);
 const validation=await page.evaluate(()=>window.rescanValidation);await writeFile(join(args.output,'postgis.json'),JSON.stringify(validation,null,2)+'\n');
 assert(validation?.passed,JSON.stringify(validation));record(stage,{checks:validation.checks});}

 if(args.checks!=='postgis'){stage='native-point-coverage';await page.locator('[data-native]').click();
 const nativeUntil=Date.now()+310000;while(Date.now()<nativeUntil&&!await page.evaluate(()=>Boolean(window.nativeValidation)))await page.waitForTimeout(250);
 const native=await page.evaluate(()=>window.nativeValidation);await writeFile(join(args.output,'native.json'),JSON.stringify(native,null,2)+'\n');assert(native?.passed,JSON.stringify(native));record(stage,{checks:native.checks,implementationSha256:native.implementationSha256});}
 if(args.checks!=='native'){const validation=await page.evaluate(()=>window.rescanValidation);
 await page.locator('.scanner-revision-history [data-ui=collapse-header]').click();
 await page.waitForTimeout(250);
 const old=validation.snapshots.history.revisions.find(r=>r.id===validation.snapshots.older.scannerRevision.id),current=validation.snapshots.history.currentRevision;
 const selected=()=>page.evaluate(()=>JSON.parse(document.querySelector('[data-revision-selection]').textContent));
 assert.deepEqual(await selected(),[current]);record('history-default-is-current-only');
 const oldSelector='.scanner-revision-history input[value="'+old.id+'"]';
 await page.locator(oldSelector).click();assert((await selected()).includes(old.id));record('history-toggle-includes-older-revision');
 await page.evaluate(selector=>document.querySelector(selector).focus(),oldSelector);await page.keyboard.press('Space');
 assert(!(await selected()).includes(old.id));record('history-keyboard-toggle');
 await page.locator(oldSelector).click();
 const dimensions=await page.evaluate(()=>({viewport:innerWidth,pageWidth:document.documentElement.scrollWidth,
   targets:[...document.querySelectorAll('.scanner-revision-history [data-ui=checkbox]')].map(e=>e.getBoundingClientRect().height)}));
 assert(dimensions.targets.every(h=>h>=44));assert(dimensions.pageWidth<=dimensions.viewport+1);record('history-touch-targets-and-reflow',dimensions);
 await page.screenshot({path:join(args.output,'scanner-history.png')});
 for(const state of ['older','superseded']){
  await page.evaluate(state=>{const e=document.querySelector('select');e.value=state;e.dispatchEvent(new Event('change',{bubbles:true}));},state);
  await page.waitForTimeout(150);
  const actual=await page.evaluate(()=>({message:document.body.innerText,form:!!document.querySelector('section[aria-label="Review candidate into place"]')}));
  assert.equal(actual.form,state==='older');assert(actual.message.includes(state==='older'?'Older scanner result.':'historical detection is read-only'));
  await page.screenshot({path:join(args.output,state+'.png')});record('revision-actionability-'+state);
 }
 for(const [state,text] of [['stale','Previous scan result'],['reviewed','Not detected in the latest scan'],['excluded','Excluded by the latest verified scanning rules']]){
  await page.evaluate(state=>{const e=document.querySelector('select');e.value=state;e.dispatchEvent(new Event('change',{bubbles:true}));},state);
  await page.waitForTimeout(150);assert(await page.evaluate(text=>document.body.innerText.includes(text),text));
  await page.screenshot({path:join(args.output,state+'.png')});record('visible-'+state);
 }
 await page.locator('[data-language="pt"]').click();await page.waitForTimeout(150);
 assert(await page.evaluate(()=>document.body.innerText.includes('Excluído pelas regras de análise verificadas')));record('portuguese-status');
 await page.locator('button[data-theme]').click();await page.waitForTimeout(150);await page.screenshot({path:join(args.output,'excluded-dark-pt.png')});record('dark-theme-status');
 record('preserved-history',{states:Object.keys(validation.snapshots)});}
 report.passed=true;
}catch(error){if(stage==='machine-login')report.loginState=await page?.evaluate(()=>({origin:location.origin,path:location.pathname,usernameField:!!document.querySelector('#username'),mfaChoice:!!document.querySelector('#topomare-mfa-select-form'),mfaCode:!!document.querySelector('#topomare-mfa-code'),canvas:!!document.querySelector('canvas.maplibregl-canvas')})).catch(()=>({unavailable:true}));report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,6500);report.stage=stage;if(authenticated)report.fixtureErrors=await page.evaluate(()=>window.fixtureErrors??[]).catch(()=>[]);process.exitCode=1;if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
 if(context)await Promise.race([context.close().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,15000))]);if(webdriver)await webdriver.close().catch(()=>{});if(device)await device.close().catch(()=>{});
 if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');
}
process.exit(process.exitCode??0);
