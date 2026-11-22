// The release bundle's two memory measures (vite.release.config.mjs; e7, 2026-11-22): region outlines served as one JSON
// string, and Cesium imported from its own prebuilt bundle at /cesium/index.js.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {transform} from 'esbuild';
import {init,parse} from 'es-module-lexer';
import {antdBarrelMap,antdImportsPlugin,rewriteAntdImports} from '../../apps/rockdev-web/release-antd-imports.mjs';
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

const antdBarrel=fileURLToPath(new URL('../../node_modules/antd/es/index.js',import.meta.url));
const antdMap=()=>antdBarrelMap(antdBarrel);

test('the antd map is the installed barrel: every name, re-exported from the very file and binding the barrel uses',async()=>{
  await init;const map=antdMap();
  // Derived independently of the map: the names the barrel exports, as the module lexer reads them.
  const exported=parse(await readFile(antdBarrel,'utf8'))[1].map(entry=>entry.n).sort();
  assert.deepStrictEqual([...map.keys()].sort(),exported);
  for(const [name,target] of map){
    const file=fileURLToPath(new URL('../../node_modules/'+target.source,import.meta.url));
    const names=parse(await readFile(file,'utf8'))[1].map(entry=>entry.n);
    assert.ok(names.includes(target.imported),`${target.source} exports ${target.imported} (${name})`);
  }
  for(const name of ['theme','App','ConfigProvider','message','Button'])assert.equal(map.get(name)?.imported,'default',name);
  assert.equal(map.get('theme').source,'antd/es/theme/index.js');
  assert.equal(map.get('ConfigProvider').source,'antd/es/config-provider/index.js');
  assert.deepStrictEqual(map.get('unstableSetRender'),{source:'antd/es/config-provider/UnstableContext.js',imported:'unstableSetRender'});
  const directory=await mkdtemp(resolve(tmpdir(),'rockdev-antd-barrel-'));
  try{
    await writeFile(resolve(directory,'index.js'),"export { default as Button } from './button';\nimport './style.css';\n");
    await mkdir(resolve(directory,'button'));await writeFile(resolve(directory,'button','index.js'),'export default 1;');
    assert.throws(()=>antdBarrelMap(resolve(directory,'index.js')),/not a plain re-export: import '\.\/style\.css'/u);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('TypeScript imports from antd become per-component imports: type imports, X as Y, theme/App/ConfigProvider, the locale',async()=>{
  const source=`import { type ButtonProps, Button, Space as AntSpace, theme, App, ConfigProvider } from 'antd';
import type { TableProps } from 'antd';
import ptPT from 'antd/locale/pt_PT.js';
export { Typography, Flex as Row2 } from 'antd';
export const used=(props:ButtonProps,table?:TableProps<object>)=>[Button,AntSpace,theme.useToken,App,ConfigProvider,ptPT,props,table];`;
  const {code:compiled}=await transform(source,{loader:'ts',format:'esm',target:'es2022'});
  const result=await rewriteAntdImports(compiled,antdMap());
  assert.ok(result);assert.equal(result.kept,0);
  assert.doesNotMatch(result.code,/from\s*["']antd["']/u);
  for(const expected of ['import { default as Button } from "antd/es/button/index.js";',
    'import { default as AntSpace } from "antd/es/space/index.js";','import { default as theme } from "antd/es/theme/index.js";',
    'import { default as App } from "antd/es/app/index.js";','import { default as ConfigProvider } from "antd/es/config-provider/index.js";'])
    assert.ok(result.code.includes(expected),expected);
  // esbuild lowers TypeScript re-exports to imports and local exports. Keep the original public names bound to
  // the same antd components after rewriting those imports.
  assert.ok(result.code.includes('import { default as Typography } from "antd/es/typography/index.js";'));
  assert.ok(result.code.includes('import { default as Flex } from "antd/es/flex/index.js";'));
  const exported = new Map(parse(result.code)[1].map(entry => [entry.n, entry.ln]));
  assert.equal(exported.get('Typography'), 'Typography');
  assert.equal(exported.get('Row2'), 'Flex');
  // Re-exports as the rewrite sees them in JavaScript (the core's dist, web-ui): each to its component file.
  const reexport=await rewriteAntdImports('export { Typography, Flex as Row2 } from "antd";\nexport const x = 1;',antdMap());
  assert.equal(reexport.code,'export { default as Typography } from "antd/es/typography/index.js"; '+
    'export { default as Row2 } from "antd/es/flex/index.js";\nexport const x = 1;');
  assert.match(result.code,/from\s*["']antd\/locale\/pt_PT\.js["']/u,'the locale import is untouched');
  assert.doesNotMatch(result.code,/TableProps|ButtonProps/u,'type-only names bind nothing at runtime');
  // Literal `type` specifiers, should any survive a transform, are dropped; a statement of only types disappears.
  const literal=await rewriteAntdImports('import { type X, Button as B } from "antd";\nimport { type Y } from "antd";\nB;',antdMap());
  assert.equal(literal.code,'import { default as B } from "antd/es/button/index.js";\n\nB;');
});

test('antd imports the rewrite cannot keep equivalent are refused, and the ones it leaves are counted',async()=>{
  const map=antdMap();
  await assert.rejects(rewriteAntdImports('import antd from "antd";',map),/antd has no default export/u);
  await assert.rejects(rewriteAntdImports('import antd, { Button } from "antd";',map),/antd has no default export/u);
  await assert.rejects(rewriteAntdImports('import { NotAComponent } from "antd";',map),/antd does not export NotAComponent/u);
  for(const kept of ['import * as antd from "antd";','import "antd";','export * from "antd";','const m=import("antd");']){
    const result=await rewriteAntdImports(kept,map);
    assert.equal(result.code,kept,kept);assert.equal(result.kept,1,kept);assert.equal(result.rewritten,0,kept);
  }
  assert.equal(await rewriteAntdImports('import x from "antd-mobile";\nimport y from "./antd.js";',map),null);
  const plugin=antdImportsPlugin(antdBarrel),context={error(message){throw Error(message);}};
  assert.equal(await plugin.transform.call(context,'import { Button } from "./index.js";','/src/node_modules/antd/es/space/index.js'),null,
    "antd's own modules are never rewritten");
  await assert.rejects(plugin.transform.call(context,'import { Nope } from "antd";','/src/apps/rockdev-web/src/a.tsx'),/a\.tsx: antd does not export Nope/u);
});

test('every antd import in the web app, web-ui and the core dist rewrites to the barrel\'s own component files',async()=>{
  const map=antdMap(),root=fileURLToPath(new URL('../../',import.meta.url)),names=new Set();let modules=0,statements=0;
  const files=async(directory,pattern)=>(await readdir(resolve(root,directory),{recursive:true})).filter(name=>pattern.test(name)&&
    !/(^|\/)(test|__tests__)\/|\.(test|spec)\.[jt]sx?$|\.d\.ts$/u.test(name)).map(name=>resolve(root,directory,name));
  const inputs=[...await files('apps/rockdev-web/src',/\.tsx?$/u),...await files('packages/web-ui/src',/\.tsx?$/u),
    ...await files('node_modules/@topomare/rockexplorer/dist',/\.js$/u)];
  for(const file of inputs){
    const original=await readFile(file,'utf8');if(!original.includes('antd'))continue;
    const code=file.endsWith('.js')?original:(await transform(original,{loader:file.endsWith('x')?'tsx':'ts',jsx:'automatic',format:'esm',target:'es2022'})).code;
    const result=await rewriteAntdImports(code,map);if(!result)continue;
    assert.equal(result.kept,0,`${file} keeps an antd import the rewrite cannot narrow`);
    assert.doesNotMatch(result.code,/from\s*["']antd["']/u,file);
    for(const match of result.code.matchAll(/(?:import|export) \{ (\w+) as (\w+) \} from "(antd\/es\/[^"]+)";/gu)){
      const name=[...map].find(([,target])=>target.source===match[3]&&target.imported===match[1])?.[0];
      assert.ok(name,`${file}: ${match[3]} ${match[1]} is a barrel export`);names.add(name);
    }
    modules++;statements+=result.rewritten;
  }
  assert.ok(modules>10&&statements>=modules,`antd importers found: ${modules} modules, ${statements} statements`);
  for(const name of ['Button','ConfigProvider','App','theme'])assert.ok(names.has(name),`${name} is in use`);
  console.log(`antd: ${statements} statements in ${modules} modules, ${names.size} of ${map.size} barrel exports in use`);
});

test('the release configuration takes the transform from its tested module',async()=>{
  const config=await readFile(new URL('../../apps/rockdev-web/vite.release.config.mjs',import.meta.url),'utf8');
  assert.match(config,/from '\.\/release-region-outlines\.mjs'/u);
  assert.match(config,/from '\.\/release-antd-imports\.mjs'/u);
  assert.match(config,/antdImportsPlugin\(antdBarrel\)\]/u);
  assert.match(config,/external:\[\.\.\.\(external\?\?\[\]\),\/\^cesium\$\/u\]/u);
  assert.ok(config.includes("CESIUM_URL='/cesium/index.js'"));
});
