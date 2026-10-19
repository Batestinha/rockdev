// Native Jelly/WebView smoke via Android accessibility and trusted ADB input.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {productionFixture} from './production-fixture.mjs';
const [buildArg,outputArg,serial]=process.argv.slice(2);assert(buildArg&&outputArg&&serial);
const output=resolve(outputArg);await mkdir(output,{mode:0o700});
const adb=(...args)=>execFileSync('adb',['-s',serial,...args],{encoding:'utf8',timeout:45000}).trim();
const report={boundary:'Waydroid-Android-Jelly-WebView-production-App-synthetic-HTTP',physicalDevice:false,serial,checks:[],fixtureErrors:[]};
const fixture=await productionFixture({build:resolve(buildArg),report});
const port=new URL(fixture.base).port,xml='/sdcard/rockdev-ui-modernization-waydroid.xml';
assert(!adb('reverse','--list').includes('tcp:'+port));
const originalSize=adb('shell','wm','size'),originalDensity=adb('shell','wm','density');
const resources={owner:'rockdev-ui-modernization-waydroid',serial,reverse:'tcp:'+port,origin:fixture.base,xml,
  originalSize,originalDensity,package:'org.lineageos.jelly',cleanup:'Remove exact XML/reverse; restore exact display overrides; test tab must be closed before session stops'};
await writeFile(join(output,'resources.json'),JSON.stringify(resources,null,2)+'\n');
const readTree=()=>{adb('shell','uiautomator','dump',xml);return adb('shell','cat',xml);};
const screenshot=async name=>writeFile(join(output,name+'.png'),execFileSync('adb',['-s',serial,'exec-out','screencap','-p'],{timeout:30000}));
const wait=async run=>{const end=Date.now()+45000;let last;while(Date.now()<end){try{return await run();}catch(error){last=error;await new Promise(resolve=>setTimeout(resolve,500));}}throw last;};
const tap=async label=>wait(async()=>{
  const tree=readTree(),node=[...tree.matchAll(/<node\b[^>]*>/gu)].map(m=>m[0]).find(node=>(node.includes(`text="${label}"`)||node.includes(`content-desc="${label}"`))&&node.includes('enabled="true"'));
  assert(node,'No accessible control: '+label);const b=node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/u);assert(b);const [,x,y,r,bottom]=b.map(Number);
  assert(r>x&&bottom>y);adb('shell','input','tap',String(Math.round((x+r)/2)),String(Math.round((y+bottom)/2)));
});
try{
  adb('reverse','tcp:'+port,'tcp:'+port);adb('shell','wm','size','1080x2400');adb('shell','wm','density','420');
  report.android=adb('shell','getprop','ro.build.version.release');report.webview=adb('shell','dumpsys','package','com.android.webview').match(/versionName=([^\s]+)/u)?.[1];
  adb('shell','am','start','-a','android.intent.action.VIEW','-d',fixture.base,'-p','org.lineageos.jelly');
  await wait(async()=>assert(/Abrir pesquisa|Open search/u.test(readTree()),'Workspace has not loaded'));
  const portuguese=readTree().includes('Abrir pesquisa');report.language=portuguese?'pt':'en';
  await screenshot('map');report.checks.push('native-jelly-loads-production-map');
  await tap(portuguese?'Lista':'List');await wait(async()=>assert(readTree().includes('Fixture boulder'),'List has not opened'));
  await screenshot('list');report.checks.push('native-touch-opens-list');
  await tap(portuguese?'Mapa':'Map');await tap(portuguese?'Mais':'More');
  const paths=portuguese?'Percursos de aproximação e trilhos':'Approach Paths &amp; Trails';await wait(async()=>assert(readTree().includes(paths),'Task menu missing'));
  await screenshot('task-menu');report.checks.push('native-touch-task-menu');
  await tap(paths);await wait(async()=>assert(readTree().includes(portuguese?'Desenhar trilho':'Draw trail'),'Paths has not opened'));
  await screenshot('paths');report.checks.push('native-touch-opens-paths');
  await writeFile(join(output,'workspace-accessibility.xml'),readTree());assert.deepEqual(fixture.fixture.errors,[]);assert.deepEqual(report.fixtureErrors,[]);report.passed=true;
}catch(error){report.error=String(error);report.passed=false;await screenshot('failure').catch(()=>{});await writeFile(join(output,'failure.xml'),readTree()).catch(()=>{});}
finally{
  // Reset only overrides created by this script, respecting any original override.
  adb('shell','wm','size',originalSize.match(/Override size: (\S+)/u)?.[1]??'reset');
  adb('shell','wm','density',originalDensity.match(/Override density: (\S+)/u)?.[1]??'reset');
  adb('shell','rm','-f',xml);adb('reverse','--remove','tcp:'+port);await fixture.close();
  resources.displayRestored=true;resources.reverseRemoved=true;resources.xmlRemoved=true;
  await writeFile(join(output,'resources.json'),JSON.stringify(resources,null,2)+'\n');await writeFile(join(output,'summary.json'),JSON.stringify(report,null,2)+'\n');
}
console.log(JSON.stringify(report));assert(report.passed,'Waydroid browser smoke failed');
