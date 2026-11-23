#!/usr/bin/env node
// Emit a workspace's JavaScript for a release image with esbuild, file by file (no bundling): src/**/*.ts(x) to dist/,
// keeping the tree, the ESM imports as written and the JSON files tsc would copy (resolveJsonModule). (e7, 2026-11-22:
// with core 2.11.0's larger types rockdev-api's tsc alone reached ~2.2 GB inside the shared builder's 3 GiB.) Types are
// not checked here: the release's host tests run the contracts, API and web typechecks on the exact commit before any
// activation. Vitest transpiles these same sources with esbuild, so the tests run this emit's semantics.
//   node scripts/emit-release-js.mjs packages/contracts services/api …
import {build} from 'esbuild';
import {copyFile,mkdir,readFile,readdir,rm} from 'node:fs/promises';
import {dirname,join,relative} from 'node:path';

async function files(dir){
  const out=[];
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const path=join(dir,entry.name);
    if(entry.isDirectory())out.push(...await files(path));else out.push(path);
  }
  return out;
}
const workspaces=process.argv.slice(2);
if(!workspaces.length)throw Error('usage: emit-release-js.mjs <workspace dir>…');
for(const workspace of workspaces){
  const src=join(workspace,'src'),dist=join(workspace,'dist'),all=await files(src);
  const entryPoints=all.filter(path=>/\.(ts|tsx|mts)$/u.test(path)&&!/\.d\.ts$/u.test(path)&&!/\.(test|spec)\.tsx?$/u.test(path));
  await rm(dist,{recursive:true,force:true});
  const result=await build({entryPoints,outdir:dist,outbase:src,bundle:false,format:'esm',platform:'node',target:'es2022',
    jsx:'automatic',tsconfig:join(workspace,'tsconfig.json'),sourcemap:false,logLevel:'warning'});
  if(result.errors.length)throw Error(`${workspace}: ${result.errors.length} esbuild errors`);
  // An executable entry (the native verifier CLI is spawned directly) must keep its hashbang line.
  for(const path of entryPoints){
    if(!(await readFile(path,'utf8')).startsWith('#!'))continue;
    const emitted=join(dist,relative(src,path)).replace(/\.(ts|tsx|mts)$/u,'.js');
    if(!(await readFile(emitted,'utf8')).startsWith('#!'))throw Error(`${emitted} lost its hashbang line`);
  }
  const json=all.filter(path=>path.endsWith('.json'));
  for(const path of json){const target=join(dist,relative(src,path));await mkdir(dirname(target),{recursive:true});await copyFile(path,target);}
  console.log(`${workspace}: ${entryPoints.length} modules, ${json.length} json`);
}
