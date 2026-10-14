import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
for(const key of ['output','runtime','credentials'])assert(args[key]&&resolve(args[key])===args[key],`Provide an absolute --${key}`);
const root=resolve(import.meta.dirname,'../..'),fixture=join(args.output,'static');
await mkdir(args.output,{mode:0o700});await writeFile(join(args.output,'resources.json'),JSON.stringify({owner:'place-creation-matrix',transient:[fixture],removalCondition:'runner finally'}));
const cases=[];let passed=false;
try{
 await build({configFile:false,plugins:[react()],root:join(root,'apps/rockdev-web'),worker:{format:'es'},logLevel:'warn',define:{CESIUM_BASE_URL:JSON.stringify('/cesium/'),'import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED':JSON.stringify('true')},build:{target:'esnext',outDir:fixture,rollupOptions:{input:join(root,'apps/rockdev-web/test/browser-workspace-discovery.html')}}});
 for(const browser of ['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox']){
  const output=join(args.output,browser);await new Promise((done,reject)=>{const child=spawn(process.execPath,['--import','tsx',join(root,'scripts/tests/place-creation-browser.mjs'),'--browser',browser,'--output',output,'--fixture',fixture,'--runtime',args.runtime,'--credentials',args.credentials],{cwd:root,env:process.env,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code===0?done():reject(Error(browser+' failed')));});
  const report=JSON.parse(await readFile(join(output,'report.json'),'utf8'));assert(report.passed);cases.push({browser,report:join(output,'report.json')});
 }
 passed=true;
}finally{await rm(fixture,{recursive:true,force:true});await writeFile(join(args.output,'summary.json'),JSON.stringify({passed,cases,staticRemoved:true},null,2)+'\n');}
