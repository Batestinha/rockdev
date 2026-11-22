#!/usr/bin/env node
// verify-cesium-release.mjs [dist]: the release bundle imports Cesium from /cesium/index.js (vite.release.config.mjs), a
// module verify-web-release does not follow (e7, 2026-11-22). The served index.js must be Cesium's own prebuilt bundle byte
// for byte, the bundle must import it, and its static runtime (Workers, ThirdParty, Assets, Widgets) must ship whole.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repository=fileURLToPath(new URL('..',import.meta.url));
export const CESIUM_RUNTIME_DIRECTORIES=['Workers','ThirdParty','Assets','Widgets'];

const sha256=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const fileCount=async root=>(await readdir(root,{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).length;

export async function verifyCesiumRelease(dist,cesiumBuild=resolve(repository,'node_modules/cesium/Build/Cesium')){
  const served=await sha256(resolve(dist,'cesium/index.js'));
  assert.equal(served,await sha256(resolve(cesiumBuild,'index.js')),'dist/cesium/index.js differs from Cesium\'s prebuilt bundle');
  const assets=(await readdir(resolve(dist,'assets'))).filter(name=>name.endsWith('.js'));
  let importers=0;
  for(const name of assets)if((await readFile(resolve(dist,'assets',name),'utf8')).includes('"/cesium/index.js"'))importers++;
  assert.ok(importers>0,'No compiled module imports /cesium/index.js');
  const files={};
  for(const directory of CESIUM_RUNTIME_DIRECTORIES){
    const shipped=await fileCount(resolve(dist,'cesium',directory)),expected=await fileCount(resolve(cesiumBuild,directory));
    assert.ok(shipped>0&&shipped===expected,`dist/cesium/${directory} holds ${shipped} files; Cesium ships ${expected}`);
    files[directory]=shipped;
  }
  return {sha256:served,importers,files};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const result=await verifyCesiumRelease(resolve(process.argv[2]??'apps/rockdev-web/dist'));
  console.log('CESIUM-RELEASE-OK '+JSON.stringify(result));
}
