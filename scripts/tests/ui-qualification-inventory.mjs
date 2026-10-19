// Read-only inventory. Route presence is evidence of registration, not behavior.
// Run: node --import tsx scripts/tests/ui-qualification-inventory.mjs <new-output.json>
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {resolve,dirname,relative,join} from 'node:path';
import ts from 'typescript';
import {createServer} from '../../services/api/src/server.ts';

const root=resolve(import.meta.dirname,'../..'),output=process.argv[2];
assert(output,'An explicit output file is required');
const routes=[];
const server=createServer({logger:false,pool:{query:async()=>{throw Error('Inventory must not query a database');}},
  access:{},catalogProposals:{},catalogEvidenceToken:'isolated-ui-inventory-token-0000000001',
  featureFlags:{spatialEpoch:true,dgtAcquisition:true,discovery:true,offlineSyncV9:true,offlineSyncV10:true,cesium3D:true},
  observeRoute:route=>{for(const method of [].concat(route.method))if(method!=='HEAD')routes.push({method,url:route.url});}});
await server.ready();await server.close();
const sourceRoots=['apps/rockdev-web/src','packages/web-ui/src'];
const files=new Map();
for(const dir of sourceRoots)for(const name of await readdir(join(root,dir),{recursive:true})){
  if(!/\.(?:tsx?|mjs)$/u.test(name))continue;
  const path=join(dir,name),source=await readFile(join(root,path),'utf8');
  files.set(path,{source,ast:ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true),imports:[],controls:[],requests:[]});
}
function resolveImport(file,specifier){
  if(specifier==='@topomare/rockdev-web-ui')return 'packages/web-ui/src/index.ts';
  if(!specifier.startsWith('.'))return null;
  const base=relative(root,resolve(root,dirname(file),specifier)).replace(/\.(?:js|mjs)$/u,'');
  return [base,base+'.ts',base+'.tsx',base+'/index.ts',base+'/index.tsx'].find(path=>files.has(path))??null;
}
const routePattern=path=>new RegExp('^'+path.split('/').map(p=>p.startsWith(':')?'[^/]+':p==='*'?'.*':p.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('/')+'$');
for(const [path,file] of files){
  const location=node=>({file:path,line:file.ast.getLineAndCharacterOfPosition(node.getStart(file.ast)).line+1});
  const walk=node=>{
    if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier)){
      const target=resolveImport(path,node.moduleSpecifier.text);if(target)file.imports.push(target);
    }
    if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&ts.isStringLiteral(node.arguments[0])){
      const target=resolveImport(path,node.arguments[0].text);if(target)file.imports.push(target);
    }
    if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
      const handlers=node.attributes.properties.filter(p=>ts.isJsxAttribute(p)&&/^on[A-Z]/u.test(p.name.getText(file.ast)));
      if(handlers.length){
        const labels=node.attributes.properties.filter(p=>ts.isJsxAttribute(p)&&['aria-label','title','label','placeholder','role','disabled'].includes(p.name.getText(file.ast)));
        file.controls.push({...location(node),component:node.tagName.getText(file.ast),
          handlers:handlers.map(p=>p.getText(file.ast).slice(0,350)),attributes:labels.map(p=>p.getText(file.ast)),
          context:node.parent.getText(file.ast).slice(0,450),runtime:'unverified-until-mapped-to-journey'});
      }
    }
    if(ts.isStringLiteralLike(node)||ts.isTemplateExpression(node)){
      const raw=node.getText(file.ast);
      if(/\/(?:api\/)?v\d+\/rockdev\//u.test(raw)){
        const template=ts.isTemplateExpression(node)?node.head.text+node.templateSpans.map(span=>'__PARAM__'+span.literal.text).join(''):node.text;
        const match=template.match(/\/(?:api\/)?v\d+\/rockdev\/[^\s'"`]*/u);
        if(match){const requestPath=match[0].replace(/^\/api\//u,'/').split('?')[0];
          const sample=requestPath.replaceAll('__PARAM__','parameter');
          const registered=routes.filter(r=>routePattern(r.url).test(sample));
          file.requests.push({...location(node),template:requestPath,registered:registered.map(r=>r.method+' '+r.url),
            registration:registered.length?'registered':'requires-review',expression:raw.slice(0,600)});
        }
      }
    }
    ts.forEachChild(node,walk);
  };walk(file.ast);
}
const reachable=new Set(),queue=['apps/rockdev-web/src/main.tsx'];
while(queue.length){const path=queue.pop();if(reachable.has(path)||!files.has(path))continue;reachable.add(path);queue.push(...files.get(path).imports);}
const modules=[...files].map(([path,file])=>({path,reachable:reachable.has(path),imports:[...new Set(file.imports)],
  controls:file.controls,requests:file.requests}));
await writeFile(resolve(output),JSON.stringify({schemaVersion:1,entry:'apps/rockdev-web/src/main.tsx',
  limitations:['Import reachability includes conditional and unused exports; verify runtime mounting before calling a defect.',
    'Template route comparison does not prove HTTP method, payload, permission or persistence correctness.',
    'Dynamically assembled URLs and programmatic controls require manual review.'],
  routes,modules,summary:{registeredRoutes:routes.length,modules:modules.length,reachableModules:reachable.size,
    reachableControls:modules.filter(m=>m.reachable).reduce((n,m)=>n+m.controls.length,0),
    reachablePathReferences:modules.filter(m=>m.reachable).reduce((n,m)=>n+m.requests.length,0)}},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({output,modules:modules.length,routes:routes.length}));
