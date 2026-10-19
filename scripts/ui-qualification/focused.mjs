// Continue after independent failures; preserve every result and owned fixture path.
import {spawn} from 'node:child_process';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const output=resolve(process.argv[2]??'');assert(process.argv[2]);await mkdir(output,{mode:0o700});
const root=resolve('apps/rockdev-web/test');
const cases=[
  ['language-shell','language-shell-browser.mjs',{}],
  ['offline-permit','offline-permit-browser.mjs',{ROCKDEV_TEST_WEBKIT:'1'}],
  ['offline-photo','offline-photo-browser.mjs',{ROCKDEV_TEST_WEBKIT:'1'}],
  ['offline-replacement','offline-replacement-browser.mjs',{ROCKDEV_TEST_WEBKIT:'1'}],
  ...['chromium','firefox','webkit'].flatMap(engine=>[
    ['update-'+engine,'application-update-browser.mjs',{ROCKDEV_TEST_BROWSER:engine,ROCKDEV_UPDATE_TEST_OUTPUT:join(output,'update-'+engine)}],
    ['access-'+engine,'main-map-access-browser.mjs',{ROCKDEV_BROWSER_ENGINE:engine,ROCKDEV_BROWSER_BUNDLED:'1'}],
    ['drawpile-'+engine,'drawpile-workflow-browser.mjs',{ROCKDEV_BROWSER_ENGINE:engine}],
  ]),
  ['search-desktop','search-workflow-browser.mjs',{},join(output,'search-desktop')],
  ['search-mobile','search-workflow-browser.mjs',{ROCKDEV_MOBILE_LAYOUT:'1'},join(output,'search-mobile')],
  ['browse-recovery','browse-recovery-browser.mjs',{},join(output,'browse-recovery')],
  ['browse-recovery-mobile','browse-recovery-browser.mjs',{ROCKDEV_MOBILE_LAYOUT:'1'},join(output,'browse-recovery-mobile')],
  ['approach-metrics','approach-metrics-browser.mjs',{ROCKDEV_FRONTEND_SCREENSHOT_DIRECTORY:output}],
];
const reports=[];
for(const [name,script,environment,arg] of cases){
  if(process.env.UI_QUAL_FOCUSED_FILTER&&!process.env.UI_QUAL_FOCUSED_FILTER.split(',').some(filter=>name.includes(filter)))continue;
  const log=join(output,name+'.log'),handle=await open(log,'wx'),start=new Date().toISOString();
  const result=await new Promise(resolve=>{const child=spawn(process.execPath,['--import','tsx',join(root,script),...(arg?[arg]:[])],{
    env:{...process.env,...environment},stdio:['ignore',handle.fd,handle.fd]});
    child.once('error',error=>resolve({code:null,error:String(error)}));child.once('exit',(code,signal)=>resolve({code,signal}));});
  await handle.close();reports.push({name,script,environment,log: name+'.log',start,end:new Date().toISOString(),...result});
  await writeFile(join(output,'summary.json'),JSON.stringify({boundary:'focused-real-components-synthetic-services',reports},null,2)+'\n');console.log(JSON.stringify(reports.at(-1)));
}
if(reports.some(r=>r.code!==0))process.exitCode=1;
