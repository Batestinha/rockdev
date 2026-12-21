// The release bundle's two memory measures (vite.release.config.mjs; e7, 2026-11-22): region outlines served as one JSON
// string, and Cesium imported from its own prebuilt bundle at /cesium/index.js.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {REGION_OUTLINE_HEAD,regionOutlineModule,regionOutlinesPlugin} from '../../apps/rockdev-web/release-region-outlines.mjs';
import {CESIUM_RUNTIME_DIRECTORIES,verifyCesiumRelease} from '../verify-cesium-release.mjs';

const regions=new URL('../../node_modules/@topomare/administrative-areas/regions/',import.meta.url);
const evaluate=code=>import('data:text/javascript;charset=utf-8,'+encodeURIComponent(code));

test('a transformed region outline module evaluates to the same data (PT, ES, CA)',async()=>{
  for(const country of ['PT','ES','CA']){
    const file=new URL(country+'.js',regions),code=await readFile(file,'utf8');
    const transformed=regionOutlineModule(code);
    assert.match(transformed,/^export default JSON\.parse\("/u);
    assert.ok(transformed.length<code.length*1.2,`${country}: the string form stays about the size of the original`);
    const [original,served]=await Promise.all([import(file.href),evaluate(transformed)]);
    assert.ok(Array.isArray(original.default)&&original.default.length>0,country);
    assert.deepStrictEqual(served.default,original.default,country);
  }
});

test('a region outline module that is not exactly the generated `export default <JSON>;` fails the build',async()=>{
  const plugin=regionOutlinesPlugin(),id='/src/node_modules/@topomare/administrative-areas/regions/PT.js';
  const context={error(message){throw Error(message);}};
  const bad=[
    'export default [1,2];\n',
    REGION_OUTLINE_HEAD+'export default [1,2];\nexport const extra=1;\n',
    REGION_OUTLINE_HEAD+'export default [1,unknown];\n',
    REGION_OUTLINE_HEAD+'export default [1,2]\n',
    REGION_OUTLINE_HEAD+'export const outlines=[1,2];\n',
    REGION_OUTLINE_HEAD+'export default [1,2]; console.log(1);\n',
    REGION_OUTLINE_HEAD+'export default {"a":1,};\n',
  ];
  for(const code of bad){
    assert.throws(()=>regionOutlineModule(code),/not exactly the generated header/u,code);
    assert.throws(()=>plugin.transform.call(context,code,id),/regions\/PT\.js: Region outline module is not exactly/u,code);
  }
  assert.equal(plugin.transform.call(context,'export default [1];','/src/apps/rockdev-web/src/main.tsx'),null);
  assert.equal(plugin.transform.call(context,REGION_OUTLINE_HEAD+'export const GRID=[1];',
    '/src/node_modules/@topomare/administrative-areas/index.js'),null,'only regions/XX.js modules are transformed');
  const good=plugin.transform.call(context,REGION_OUTLINE_HEAD+'export default [{"id":"x","rings":[[1,2]]}];\n',id);
  assert.deepStrictEqual((await evaluate(good.code)).default,[{id:'x',rings:[[1,2]]}]);
});

test('the Cesium release check requires the prebuilt bundle byte for byte, an importer and the whole runtime',async()=>{
  const directory=await mkdtemp(resolve(tmpdir(),'rockdev-cesium-release-'));
  try{
    const cesium=resolve(directory,'node_modules/cesium/Build/Cesium'),dist=resolve(directory,'dist');
    await mkdir(resolve(dist,'assets'),{recursive:true});
    for(const root of [cesium,resolve(dist,'cesium')]){
      await mkdir(root,{recursive:true});await writeFile(resolve(root,'index.js'),'export const Cartesian2=1;');
      for(const name of CESIUM_RUNTIME_DIRECTORIES){await mkdir(resolve(root,name,'nested'),{recursive:true});
        await writeFile(resolve(root,name,'a.js'),'1');await writeFile(resolve(root,name,'nested','b.js'),'2');}
    }
    await writeFile(resolve(dist,'assets','scene.js'),'import{Cartesian2 as e}from"/cesium/index.js";');
    const result=await verifyCesiumRelease(dist,cesium);
    assert.equal(result.importers,1);assert.deepStrictEqual(result.files,{Workers:2,ThirdParty:2,Assets:2,Widgets:2});
    await writeFile(resolve(dist,'cesium','index.js'),'export const Cartesian2=2;');
    await assert.rejects(verifyCesiumRelease(dist,cesium),/differs from Cesium's prebuilt bundle/u);
    await writeFile(resolve(dist,'cesium','index.js'),'export const Cartesian2=1;');
    await rm(resolve(dist,'cesium','Workers','nested'),{recursive:true});
    await assert.rejects(verifyCesiumRelease(dist,cesium),/dist\/cesium\/Workers holds 1 files; Cesium ships 2/u);
    await mkdir(resolve(dist,'cesium','Workers','nested'));await writeFile(resolve(dist,'cesium','Workers','nested','b.js'),'2');
    await writeFile(resolve(dist,'assets','scene.js'),'import{Cartesian2 as e}from"./cesium-scene.js";');
    await assert.rejects(verifyCesiumRelease(dist,cesium),/No compiled module imports \/cesium\/index\.js/u);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('nginx serves /cesium/ revalidated, with the same shared headers as the server, in every image that ships it',async()=>{
  const images=new URL('../../ops/images/',import.meta.url),INCLUDE='include /etc/nginx/rockdev-isolation-headers.inc;';
  const conf=await readFile(new URL('nginx.conf',images),'utf8'),shared=await readFile(new URL('nginx-isolation-headers.inc',images),'utf8');
  for(const header of ['Cross-Origin-Opener-Policy "same-origin"','Cross-Origin-Embedder-Policy "require-corp"',
    'Cross-Origin-Resource-Policy "same-origin"','Permissions-Policy'])assert.ok(shared.includes('add_header '+header),header);
  // Server-level directives are the lines at brace depth 1: headers there come only from the shared include.
  let depth=0;const serverLevel=[];
  for(const line of conf.split('\n')){const text=line.trim();if(depth===1)serverLevel.push(text);
    depth+=(text.match(/\{/gu)??[]).length-(text.match(/\}/gu)??[]).length;}
  assert.ok(serverLevel.includes(INCLUDE),'the server block includes the shared headers');
  assert.ok(!serverLevel.some(text=>text.startsWith('add_header')),'server-level headers live only in the shared include');
  const cesium=/location \^~ \/cesium\/ \{([^}]*)\}/u.exec(conf)?.[1]??'';
  assert.match(cesium,/add_header Cache-Control "no-cache" always;/u);
  assert.ok(cesium.includes(INCLUDE),'/cesium/ keeps the shared headers');
  assert.match(cesium,/try_files \$uri =404;/u);
  for(const name of (await readdir(images)).filter(file=>file.startsWith('Dockerfile'))){
    const dockerfile=await readFile(new URL(name,images),'utf8');
    if(!dockerfile.includes('ops/images/nginx.conf /etc/nginx/conf.d/default.conf'))continue;
    assert.ok(dockerfile.includes('ops/images/nginx-isolation-headers.inc /etc/nginx/rockdev-isolation-headers.inc'),
      name+' ships nginx.conf without the shared header include it needs');
  }
});

test('the release configuration takes the transform from its tested module',async()=>{
  const config=await readFile(new URL('../../apps/rockdev-web/vite.release.config.mjs',import.meta.url),'utf8');
  assert.match(config,/from '\.\/release-region-outlines\.mjs'/u);
  assert.match(config,/external:\[\.\.\.\(external\?\?\[\]\),\/\^cesium\$\/u\]/u);
  assert.ok(config.includes("CESIUM_URL='/cesium/index.js'"));
});
