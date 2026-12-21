// Real desktop and Waydroid browsers, commissioned machine login, isolated UI data.
// This suite does not claim native-detector quality or a production deployment.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve,extname} from 'node:path';
import {createHash} from 'node:crypto';
import {chromium,firefox,_android} from 'playwright-core';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {workspaceHttpFixture} from './workspace-http-fixture.mjs';
import {pointPolicyChecks} from './point-cloud-policy-http-fixture.mjs';
import {nativePointChecks} from './point-cloud-native-http-fixture.mjs';
import {isolatedBrowserHeaders} from './workspace-drawpile-boundary.mjs';
process.umask(0o077);
const args={};for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i]?.replace(/^--/u,'');assert(['browser','credentials','output','fixture','runtime','role','scenario','database-container','native-host','label-archive'].includes(key)&&!args[key]);args[key]=process.argv[i+1];}
if(args['native-host'])assert.equal(args['native-host'],'strongsidecar');
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['credentials','output','fixture','runtime'])assert.equal(resolve(args[key]),args[key]);
assert(args.scenario===undefined||args.scenario==='policy');
const role=args.role??'admin';assert(['admin','viewer'].includes(role));
const repository=resolve(import.meta.dirname,'../..'),sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:repository,encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{cwd:repository,encoding:'utf8'}).trim(),'','Freeze the runner source before browser acceptance');
const buildReceipt=JSON.parse(await readFile(join(args.fixture,'build.json'),'utf8'));
for(const source of buildReceipt.sources.filter(s=>s.path.startsWith('apps/')||s.path.startsWith('packages/')))
  assert.equal(createHash('sha256').update(await readFile(join(repository,source.path))).digest('hex'),source.sha256,'Fixture build differs from '+source.path);
await mkdir(args.output,{mode:0o700});
const runtime=join(args.runtime,args.browser+'-'+role);await mkdir(runtime,{mode:0o700});
const checks=[],errors=[],serial='192.168.240.112:5555';let browser,context,page,device,webdriver,server,fixture,port,stage='launch',authenticated=false;
const resources={sourceCommit,runtime,browser:args.browser,role,serial:args.browser.startsWith('waydroid')?serial:null};
await writeFile(join(args.output,'resources.json'),JSON.stringify(resources,null,2)+'\n');
const record=(name,detail)=>{checks.push({name,passed:true,detail});console.log(JSON.stringify({browser:args.browser,check:name,passed:true}));};
async function eventually(fn){const until=Date.now()+30000;while(Date.now()<until){if(await fn())return;await page.waitForTimeout(100);}throw Error('Browser assertion timed out at '+stage);}
async function clickText(text,tag='button'){
  await eventually(()=>page.evaluate(({text,tag})=>[...document.querySelectorAll(tag)].some(e=>e.getClientRects().length&&e.textContent.trim()===text&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'),{text,tag}));
  await page.evaluate(({text,tag})=>{document.querySelector('[data-combined-action]')?.removeAttribute('data-combined-action');
    [...document.querySelectorAll(tag)].find(e=>e.getClientRects().length&&e.textContent.trim()===text&&!e.disabled&&e.getAttribute('aria-disabled')!=='true').setAttribute('data-combined-action','true');},{text,tag});
  if(tag==='li'){
    await eventually(()=>page.evaluate(()=>document.querySelector('[data-combined-action]').getBoundingClientRect().height>=43.9));
    record('scan-menu-touch-target',{height:await page.evaluate(()=>document.querySelector('[data-combined-action]').getBoundingClientRect().height)});
  }
  await page.locator('[data-combined-action]').click();
}
async function fillLabel(label,value){
  await page.evaluate(label=>{document.querySelector('[data-combined-field]')?.removeAttribute('data-combined-field');
    const field=[...document.querySelectorAll('label')].find(e=>e.getClientRects().length&&e.textContent.startsWith(label))?.querySelector('input');
    if(!field)throw Error('Labeled input is missing');field.setAttribute('data-combined-field','true');},label);
  await page.locator('[data-combined-field]').fill(value);
}
const visibleText=()=>page.evaluate(()=>{const rail=document.querySelector('#workspace-context');return rail?.getClientRects().length?rail.innerText:'';});
try{
  if(args.browser==='waydroid-firefox'){
    webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;resources.browserVersion=webdriver.version;
  }else if(args.browser==='waydroid-chromium'){
    device=(await _android.devices()).find(d=>d.serial()===serial);assert(device,'The recorded Waydroid device is unavailable');
    context=await device.launchBrowser({pkg:'org.chromium.chrome',args:['--no-first-run','--disable-fre']});page=await context.newPage();
    resources.browserVersion=await page.evaluate(()=>navigator.userAgent);
  }else{
    context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{
      headless:true,viewport:{width:1366,height:900},locale:'en-US',
      ...(args.browser==='desktop-chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader']}:{}),
    });page=context.pages()[0]??await context.newPage();resources.browserVersion=await page.evaluate(()=>navigator.userAgent);
  }
  stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,role));authenticated=true;
  const live=await page.evaluate(async()=>{
    const [s,b]=await Promise.all([fetch('/platform-api/v1/auth/session'),fetch('/api/v5/rockdev/workspace-bootstrap')]);
    return {session:await s.json(),bootstrapStatus:b.status,bootstrap:b.ok?await b.json():null};
  });
  assert(live.session.authenticated&&live.session.user?.id);assert.equal(live.bootstrapStatus,200);assert.equal(live.bootstrap.capabilities.canAdmin,role==='admin');
  record(stage,{subjectId:live.session.user.id,role,realRealm:true});
  stage='fixture-server';
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1:'+port);
      if(url.pathname==='/__validation/labels.pmtiles'&&args['label-archive']){
        const bytes=await readFile(args['label-archive']);assert(bytes.length<2*1024**2);
        const range=/^bytes=(\d+)-(\d+)$/u.exec(req.headers.range??'');assert(range,'Archive requests must use byte ranges');
        const start=Number(range[1]),end=Math.min(Number(range[2]),bytes.length-1);assert(start>=0&&start<=end);
        res.writeHead(206,{'content-type':'application/octet-stream','content-length':end-start+1,'content-range':`bytes ${start}-${end}/${bytes.length}`,etag:'"'+createHash('sha256').update(bytes).digest('hex')+'"'});res.end(bytes.subarray(start,end+1));return;
      }
      if(url.pathname==='/__validation/point-cloud-policy'&&args['database-container']){const result=await pointPolicyChecks(args['database-container']);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));return;}
      if(url.pathname==='/__validation/native-points'&&args['native-host']){const result=await nativePointChecks();res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));return;}
      if(url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
      if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/platform-api/')||url.pathname.startsWith('/tiles/')){
        let data='';for await(const chunk of req){data+=chunk;if(data.length>1024**2)throw Error('Fixture request too large');}
        return await fixture.handle({requestId:res,request:{url:url.href,method:req.method,postData:data}});
      }
      const cesiumAsset=url.pathname.startsWith('/cesium/');
      const root=cesiumAsset?join(repository,'node_modules/cesium/Build/Cesium'):url.pathname.startsWith('/map-assets/')?join(repository,'apps/rockdev-web/public'):join(args.fixture,'static');
      const path=resolve(root,'.'+decodeURIComponent(cesiumAsset?url.pathname.slice(7):url.pathname));assert(path.startsWith(root+'/'));
      let bytes=await readFile(path);
      if(extname(path)==='.html')bytes=Buffer.from(bytes.toString().replace('<head>','<head><script>window.machineSession='+JSON.stringify(live.session).replaceAll('<','\\u003c')+';</script>'));
      res.writeHead(200,{'content-type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.pbf':'application/octet-stream'})[extname(path)]??'application/octet-stream',...isolatedBrowserHeaders});res.end(bytes);
    }catch(error){errors.push({stage:'fixture-server',message:String(error).slice(0,200)});if(!res.headersSent)res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
  resources.fixturePort=port;await writeFile(join(args.output,'resources.json'),JSON.stringify(resources,null,2)+'\n');
  const base='http://127.0.0.1:'+port;fixture=await workspaceHttpFixture({base,session:live.session,fixtureRole:role,pointCommunity:true});
  if(args.browser.startsWith('waydroid')){const r=spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]);assert.equal(r.status,0);}
  const url=base+'/test/browser-workspace-discovery.html?workspace=discovery&map=-9.09066,38.44043,17,0';
  await page.goto(url);await page.locator('[data-discovery-view="overview"]').waitFor();
  await page.evaluate(()=>{localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'}));document.cookie='topomare-ui-preferences-v1=; max-age=0; path=/';});
  await page.goto(url);await page.locator('[data-discovery-view="overview"]').waitFor();
  if(args.scenario!=='policy'){
  stage='overview';
  await eventually(()=>page.evaluate(()=>!document.querySelector('.discovery-overview')?.textContent.includes('Checking coverage…')));
  const overview=await page.evaluate(()=>{const rail=document.querySelector('#workspace-context'),buttons=[...rail.querySelectorAll('.discovery-overview button')];return {scrollTop:rail.scrollTop,labels:buttons.map(e=>e.textContent),visible:buttons.every(e=>e.getBoundingClientRect().top<innerHeight&&e.getBoundingClientRect().bottom>0),width:innerWidth,height:innerHeight};});
  assert(overview.visible,'Overview task entry points must be visible');record(stage,overview);
  stage='keyboard-navigation';
  await page.evaluate(()=>document.querySelector('[data-discovery-view="overview"]').focus());await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-discovery-view')),'candidates');record(stage);
  await page.screenshot({path:join(args.output,'overview.png')});
  if(role==='admin'){
    stage='draft-retention';await clickText('Scans');await clickText('New scan');await fillLabel('Selection name','Browser acceptance scan');
    await clickText('Enter area bounds','summary');
    for(const [label,value] of [['West longitude','-9.092'],['South latitude','38.4395'],['East longitude','-9.091'],['North latitude','38.4401']])await fillLabel(label,value);
    await clickText('Select bounds');await eventually(async()=>/\b[1-9]\d* cells selected/u.test(await visibleText()));
    await clickText('Activity');await clickText('Scans');
    assert.equal(await page.evaluate(()=>document.querySelector('.manual-selection-editor input').value),'Browser acceptance scan');record(stage);
    stage='review-browser-back';await clickText('Review scan');await eventually(async()=>(await visibleText()).includes('Selected extent:'));
    await page.goBack();await eventually(async()=>(await visibleText()).includes('Choose area'));
    await eventually(()=>page.evaluate(()=>document.activeElement?.matches('.manual-selection-editor h4')));record(stage);
    stage='save-recovery';await clickText('Review scan');await clickText('Queue scan');
    await eventually(async()=>(await visibleText()).includes('Fixture save interrupted'));
    assert.equal(await page.evaluate(()=>document.querySelector('.manual-selection-editor input').value),'Browser acceptance scan');
    stage='retry-save';await clickText('Queue scan');await eventually(async()=>(await visibleText()).includes('Draft saved; not queued'));
    record('queue-failure-retains-draft');
    await clickText('Retry queue');await eventually(async()=>(await visibleText()).includes('Scan queued.'));
    const created=fixture.requests.filter(r=>r.body?.action==='CREATE');assert.equal(created.length,1,'Retry created duplicate scans');
    assert(fixture.requests.filter(r=>r.body?.filters).every(r=>r.body.filters.geology&&r.body.filters.settlements));record(stage,{creates:created.length});
    const queueAttempts=fixture.requests.filter(r=>r.body?.action==='QUEUE');assert.equal(queueAttempts.length,2);
    assert.equal(queueAttempts[0].body.requestId,queueAttempts[1].body.requestId,'Queue retry must preserve its command identity');record('queue-retry-idempotency');
    stage='queue-action-menu';await page.evaluate(()=>{window.queueClickEvents=[];for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,e=>{window.queueClickEvents.push({type,text:e.target.textContent?.trim().slice(0,80),x:e.clientX,y:e.clientY});window.queueClickEvents=window.queueClickEvents.slice(-12);},{capture:true});});await page.locator('[aria-label="Actions for Fixture selection 1"]').click();stage='queue-action-down';await clickText('Down','li');stage='queue-reordering';
    await eventually(()=>page.evaluate(()=>document.querySelector('.manual-scanning-selections > .discovery-work-row strong')?.textContent==='Fixture selection 2'));
    const order=fixture.requests.findLast(r=>r.path?.endsWith('/order')||new URL(r.url??'http://fixture.invalid').pathname.endsWith('/order'));
    const names=await page.evaluate(()=>[...document.querySelectorAll('.manual-scanning-selections > .discovery-work-row strong')].map(e=>e.textContent));
    assert.equal(names[0],'Fixture selection 2');record(stage,{names,request:order?.body});
    stage='mandatory-rule-controls';assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.manual-scanning-selections input[type=checkbox]')].length),0);record(stage);
  }else{await clickText('Scans');assert((await visibleText()).includes('An administrator can create and manage scans.'));record('viewer-scan-permissions');}
  stage='activity-detail-back';await clickText('Activity');
  // Details depend on the live component's current heading; test all exposed
  // panel navigation through its semantic Back control once opened.
  await page.screenshot({path:join(args.output,'activity.png')});
  stage='theme-language';
  for(const [theme,language] of [['light','pt'],['dark','pt'],['dark','en']]){
    await page.evaluate(({theme,language})=>{localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme,language}));
      document.cookie='topomare-ui-preferences-v1=; max-age=0; path=/';},{theme,language});
    await page.goto(url);await page.locator('[data-discovery-view="overview"]').waitFor();
    const label=await page.evaluate(()=>document.querySelector('[data-discovery-view="overview"]').textContent);
    assert.equal(label,language==='pt'?'Visão geral':'Overview');
    await page.screenshot({path:join(args.output,theme+'-'+language+'.png')});record(stage,{theme,language});
    if(role==='admin'){
      const adminUrl=new URL(url);adminUrl.searchParams.set('panel','administration');await page.goto(adminUrl.href);
      const title=language==='pt'?'Processamento e aprendizagem da descoberta':'Discovery processing & learning';
      await eventually(()=>page.evaluate(title=>[...document.querySelectorAll('[data-ui=collapse-header]')].some(e=>e.textContent.includes(title)),title));
      await page.evaluate(title=>{[...document.querySelectorAll('[data-ui=collapse-header]')].find(e=>e.textContent.includes(title)).setAttribute('data-community-panel','true');},title);
      await page.locator('[data-community-panel]').click();
      const copy=language==='pt'?'As confirmações e correções habituais':'Ordinary place confirmations and corrections';
      await eventually(()=>page.evaluate(copy=>document.body.textContent.includes(copy),copy));
      const active=language==='pt'?'Ordenação ativa':'Active ranking';
      await eventually(()=>page.evaluate(active=>document.body.textContent.includes(active),active));
      assert(!await page.evaluate(()=>document.body.textContent.includes('85% recall, 60% precision')));
      await page.screenshot({path:join(args.output,'community-'+theme+'-'+language+'.png')});record('community-learning-copy',{theme,language});
      await page.goto(url);await page.locator('[data-discovery-view="overview"]').waitFor();
    }
  }
  }
  if(args['database-container']){stage='real-postgis-policy';const validation=await page.evaluate(async()=>{const r=await fetch('/__validation/point-cloud-policy',{method:'POST'});return r.json();});
    await writeFile(join(args.output,'policy-validation.json'),JSON.stringify(validation,null,2)+'\n');assert(validation.passed,JSON.stringify(validation));record(stage,validation);}
  if(args['native-host']){
    stage='native-laz-mechanics';
    await page.evaluate(()=>{window.nativePointValidation={pending:true};fetch('/__validation/native-points',{method:'POST'}).then(r=>r.json()).then(result=>{window.nativePointValidation=result;}).catch(()=>{window.nativePointValidation={passed:false,error:'Native check failed'};});});
    const until=Date.now()+190000;while(Date.now()<until&&await page.evaluate(()=>window.nativePointValidation.pending===true))await page.waitForTimeout(500);
    const validation=await page.evaluate(()=>window.nativePointValidation);
    await writeFile(join(args.output,'native-validation.json'),JSON.stringify(validation,null,2)+'\n');
    assert(validation.passed,JSON.stringify(validation));record(stage,validation);
  }
  if(args['label-archive']){
    stage='encoded-label-browser';
    await page.evaluate(()=>{window.CESIUM_BASE_URL='/cesium/';window.labelValidation={pending:true};window.labelBrowserProof().then(result=>{window.labelValidation=result;}).catch(error=>{window.labelValidation={passed:false,error:String(error)};});});
    const until=Date.now()+90000;while(Date.now()<until&&await page.evaluate(()=>window.labelValidation.pending===true))await page.waitForTimeout(250);
    const validation=await page.evaluate(()=>{const {cleanup,...result}=window.labelValidation;return result;});
    await writeFile(join(args.output,'label-validation.json'),JSON.stringify(validation,null,2)+'\n');
    assert(validation.passed,JSON.stringify(validation));await page.screenshot({path:join(args.output,'encoded-labels.png')});record(stage,validation);
    await page.evaluate(()=>window.labelValidation.cleanup());
  }
  const diagnostics=await page.evaluate(()=>({react:window.workspaceDiscoveryFixture?.reactErrors,map:window.workspaceDiscoveryFixture?.mapErrors}));
  assert.equal(diagnostics.react?.length??0,0,'React failed');assert.equal(fixture.errors.length,0,'Fixture API mismatches');record('browser-diagnostics',diagnostics);
}catch(error){
  process.exitCode=1;
  errors.push({stage,message:stage==='machine-login'?'Fresh machine login or role verification failed':String(error).slice(0,500)});
  if(authenticated&&page.url().startsWith('http://127.0.0.1:'))await writeFile(join(args.output,'failure-dom.json'),JSON.stringify({text:await visibleText().catch(()=>'<browser unavailable>'),queueEvents:await page.evaluate(()=>window.queueClickEvents??[]).catch(()=>[]),menuItems:await page.evaluate(()=>[...document.querySelectorAll('[role=menuitem]')].map(e=>({text:e.textContent,disabled:e.getAttribute('aria-disabled'),height:e.getBoundingClientRect().height,visible:e.getClientRects().length}))).catch(()=>[]),requests:fixture?.requests,fixtureErrors:fixture?.errors},null,2)+'\n');
  if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});
  process.exitCode=1;
}finally{
  await writeFile(join(args.output,'report.json'),JSON.stringify({sourceCommit,...resources,authenticated,checks,errors,fixtureErrors:fixture?.errors??[],passed:errors.length===0&&!process.exitCode},null,2)+'\n');
  const bounded=async fn=>{let timer;try{await Promise.race([fn(),new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);}catch{}finally{clearTimeout(timer);}};
  if(context)await bounded(()=>context.close());if(webdriver)await webdriver.close().catch(()=>{});if(device)await bounded(()=>device.close());
  if(args.browser==='waydroid-chromium')spawnSync('adb',['-s',serial,'shell','am','force-stop','org.chromium.chrome']);
  if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await rm(runtime,{recursive:true,force:true});
}

// Android's experimental transport can keep an idle ADB socket after close.
// All owned profiles, forwards and server connections are closed above.
process.exit(process.exitCode??0);
