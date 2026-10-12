import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium,firefox,_android} from 'playwright-core';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {pointCloudProviderChecks} from './point-cloud-provider-checks.mjs';
process.umask(0o077);
const args={};for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/u,'');
  assert(['browser','output','runtime','sample','credentials'].includes(key)&&!args[key]);args[key]=process.argv[i+1];}
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','sample'])assert.equal(resolve(args[key]),args[key]);
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'');
const raw=await readFile(args.sample);assert(raw.length<1024*1024);const sample=JSON.parse(raw);
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'provider-'+args.browser);await mkdir(runtime,{mode:0o700});
let context,device,webdriver,page,port;const serial='192.168.240.112:5555';
const report={sourceCommit,browser:args.browser,passed:false,resources:{runtime,serial:args.browser.startsWith('waydroid')?serial:null}};
const server=createServer(async(req,res)=>{
  if(req.url==='/checks'&&req.method==='POST')try{res.setHeader('content-type','application/json');res.end(JSON.stringify(pointCloudProviderChecks(sample)));}
    catch(error){res.statusCode=500;res.end(JSON.stringify({passed:false,error:String(error).slice(0,1500)}));}
  else {res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><title>Rockdev point source acceptance</title><body><h1>Point source acceptance</h1><pre id="result">Ready</pre></body></html>');}
});
try{
  if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
  else if(args.browser==='waydroid-chromium'){device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);
    context=await device.launchBrowser({pkg:'org.chromium.chrome',args:['--no-first-run','--disable-fre']});page=await context.newPage();}
  else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{
    headless:true,viewport:{width:1366,height:900},...(args.browser==='desktop-chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}: {})});page=context.pages()[0]??await context.newPage();}
  report.userAgent=await page.evaluate(()=>navigator.userAgent);
  if(args.credentials){await loginMachine(page,await machineCredential(args.credentials,'admin'));report.machineLogin=true;}
  await new Promise(resolve=>server.listen(0,'0.0.0.0',resolve));port=server.address().port;
  if(args.browser.startsWith('waydroid'))execFileSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]);
  await page.goto('http://127.0.0.1:'+port+'/');
  const checks=await page.evaluate(async()=>{const result=await(await fetch('/checks',{method:'POST'})).json();document.querySelector('#result').textContent=JSON.stringify(result,null,2);return result;});
  report.validation=checks;assert(checks.passed,JSON.stringify(checks));await page.screenshot({path:join(args.output,'provider.png')});report.passed=true;
}catch(error){report.error=String(error).slice(0,1800);process.exitCode=1;}
finally{await context?.close().catch(()=>undefined);await device?.close().catch(()=>undefined);await webdriver?.close().catch(()=>undefined);
  if(port&&args.browser.startsWith('waydroid'))try{execFileSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);}catch{}
  server.close();await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');await rm(runtime,{recursive:true,force:true});
  console.log(JSON.stringify(report));}
