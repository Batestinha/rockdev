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
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
assert.equal(args.database,'rockdev-revision-activity-db-20261013');
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555';
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,...(detail?{detail}:{})});console.log(JSON.stringify({check:name,passed:true}));};
let context,device,webdriver,page,server,port,authenticated=false,stage='launch';
async function until(fn,ms=45000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',args:['--no-first-run','--disable-fre'],timeout:45000});page=await context.newPage();}
 else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{headless:true,viewport:{width:1366,height:900},locale:'en-US',...(args.browser==='desktop-chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']}: {})});page=context.pages()[0]??await context.newPage();}
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;
 const session=await page.evaluate(async()=>{const r=await fetch('/api/v5/rockdev/workspace-bootstrap');return {status:r.status,body:await r.json(),userAgent:navigator.userAgent};});
 assert.equal(session.status,200);assert(session.body.capabilities.canAdmin);report.userAgent=session.userAgent;record(stage);
 server=createServer(async(req,res)=>{try{
  const path=new URL(req.url,'http://fixture.invalid').pathname;
  if(path==='/__validation/postgis'){
   const info=JSON.parse(execFileSync('docker',['inspect',args.database,'--format','{{json .}}'],{encoding:'utf8'}));
   assert.equal(info.Config.Labels['task.owner'],'rockdev-revision-activity-20261013');assert.equal(info.HostConfig.NetworkMode,'none');
   const child=spawn('sudo',['-n','env','TSX_DISABLE_CACHE=1','nsenter','--target',String(info.State.Pid),'--net',process.execPath,
    '--import',join(root,'node_modules/tsx/dist/loader.mjs'),join(root,'scripts/tests/scanner-activity-postgis.mjs')],{stdio:['ignore','pipe','pipe']});
   let output='',errors='';child.stdout.on('data',b=>{output+=b;if(output.length>8*1024**2)child.kill();});child.stderr.on('data',b=>{errors+=b;if(errors.length>1024**2)child.kill();});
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
 stage='isolated-postgis';await page.goto('http://127.0.0.1:'+port+'/test/browser-scanner-activity.html');await page.locator('button[data-language="en"]').click();await page.locator('[data-run]').click();
 await until(()=>page.evaluate(()=>Boolean(window.activityValidation)),190000);
 const validation=await page.evaluate(()=>window.activityValidation);await writeFile(join(args.output,'postgis.json'),JSON.stringify(validation,null,2)+'\n');assert(validation?.passed,JSON.stringify(validation));record(stage,{checks:validation.checks});

 for(const chosen of ['empty','historical','queued','retrying','running','completed','outcomes','oldRunning','rolled']){
  stage='visible-'+chosen;
  await page.evaluate(chosen=>{const select=document.querySelector('[data-case]');select.value=chosen;select.dispatchEvent(new Event('change',{bubbles:true}));},chosen);
  await until(()=>page.evaluate(chosen=>window.activityFixture?.chosen===chosen,chosen));
  const expected=validation.snapshots[chosen].progress;
  const visible=await page.evaluate(()=>({
   text:document.querySelector('.live-detection-activity').innerText,
   currentCounts:[...document.querySelectorAll('.discovery-scan-overview strong')].map(e=>Number(e.textContent.replace(/\D/g,''))),
   bar:document.querySelector('.live-detection-activity [aria-label="Finished scan jobs"] [role=progressbar]')?.style.width??null,
   history:document.querySelector('.discovery-scan-history')?.innerText??null,
   historyOpen:document.querySelector('.discovery-scan-history')?.open??false,
  }));
  assert.deepEqual(visible.currentCounts,[expected.scans.completed,expected.scans.running,expected.scans.queued]);
  if(expected.scans.total===0){assert(visible.text.includes('No scan jobs admitted for this revision yet.'));assert.equal(visible.bar,null);}
  else{const finished=expected.scans.completed+expected.scans.skipped+expected.scans.unavailable;assert.equal(visible.bar,Math.round(finished/expected.scans.total*100)+'%');}
  if(chosen==='oldRunning')assert(visible.text.includes('Earlier scanner revision · excluded from current progress'));
  if(chosen==='historical'){
   assert.equal(visible.historyOpen,false);assert(visible.history.includes('3 completed'));
   await page.locator('.discovery-scan-history > summary').click();
   assert(await page.evaluate(()=>document.querySelector('.discovery-scan-history').open&&document.querySelector('.discovery-scan-history').innerText.includes('3 completed')&&document.querySelector('.discovery-scan-history').innerText.includes('Historical jobs do not count')));
   await page.screenshot({path:join(args.output,'history-expanded.png')});record('history-disclosure-with-retained-outcomes');
   await page.evaluate(()=>document.querySelector('.discovery-scan-history > summary').focus());await page.keyboard.press('Enter');
   assert.equal(await page.evaluate(()=>document.querySelector('.discovery-scan-history').open),false);record('history-keyboard-toggle');
  }
  await page.screenshot({path:join(args.output,chosen+'.png')});record(stage,{currentCounts:visible.currentCounts,progressBar:visible.bar});
 }
 stage='portuguese-and-dark';await page.locator('[data-language="pt"]').click();
 await until(()=>page.evaluate(()=>document.querySelector('.live-detection-activity').innerText.includes('Ainda não foram admitidas tarefas de análise para esta revisão.')));
 assert(await page.evaluate(()=>document.querySelector('.discovery-scan-history > summary').textContent.includes('Revisões anteriores do analisador')));
 await page.locator('button[data-theme]').click();await page.waitForTimeout(100);await page.screenshot({path:join(args.output,'empty-dark-pt.png')});record(stage);
 stage='offline-retained-history';await page.locator('[data-offline]').click();
 assert(await page.evaluate(()=>document.querySelector('.live-detection-activity').innerText.includes('Offline · última atividade recebida')));await page.locator('.discovery-scan-history > summary').click();
 assert(await page.evaluate(()=>document.querySelector('.discovery-scan-history').innerText.includes('5 concluídas')));record(stage);
 const layout=await page.evaluate(()=>({width:innerWidth,contentWidth:document.documentElement.scrollWidth,historyTarget:document.querySelector('.discovery-scan-history > summary').getBoundingClientRect().height}));
 assert(layout.contentWidth<=layout.width+1);assert(layout.historyTarget>=44);record('reflow-and-history-touch-target',layout);
 report.passed=true;
}catch(error){report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,6500);report.stage=stage;process.exitCode=1;if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
 if(context)await Promise.race([context.close().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,15000))]);if(webdriver)await webdriver.close().catch(()=>{});if(device)await device.close().catch(()=>{});
 if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);
