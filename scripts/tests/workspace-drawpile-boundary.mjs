// Synthetic editor boundary, not a Drawpile/WASM rendering test. The real
// workspace must negotiate its current scoped cross-origin bridge protocol.
import {createHash} from 'node:crypto';
import {ROCKDEV_DRAWPILE_ORIGIN,ROCKDEV_DRAWPILE_BRIDGE_CONTRACT,RockdevDrawpileWorkflowAssetsSchema} from '@topomare/rockdev-contracts';

export const isolatedBrowserHeaders={
  'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
  'Cross-Origin-Resource-Policy':'cross-origin','Access-Control-Allow-Origin':'*',
};
export function workspaceDrawpileBoundary(parentOrigin){
  const files=['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js']
    .map(name=>({name,byteSize:1,sha256:'f'.repeat(64)}));
  const applicationSha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const manifest=RockdevDrawpileWorkflowAssetsSchema.parse({schemaVersion:1,contract:'topomare.rockdev.drawpile-workflow-assets.v1',
    applicationSha256,entryPath:`/drawpile/releases/${applicationSha256}/index.html`,files});
  const entry=ROCKDEV_DRAWPILE_ORIGIN+manifest.entryPath;
  const html='<!doctype html><title>Owned synthetic editor bridge</title><p>Protocol boundary only; no native drawing engine.</p><script>'+`
    const parentOrigin=${JSON.stringify(parentOrigin)},workflowId=new URL(location.href).searchParams.get('workflow');
    const common={schemaVersion:1,contract:${JSON.stringify(ROCKDEV_DRAWPILE_BRIDGE_CONTRACT)},workflowId};
    let current;
    addEventListener('message',event=>{
      const m=event.data;if(event.source!==parent||event.origin!==parentOrigin||m?.schemaVersion!==1||m.workflowId!==workflowId||m.contract!==common.contract)return;
      if(m.type==='OPEN'){
        const u=new URL(m.editorUrl);if(u.origin!==location.origin||u.searchParams.get('launch')!==m.launchId||u.searchParams.get('problem')!==m.problemId)return;
        current={launchId:m.launchId,problemId:m.problemId};parent.postMessage({...common,...current,type:'CANVAS_READY'},parentOrigin);
      }else if(m.type==='DISCONNECT'&&m.launchId===current?.launchId&&m.problemId===current?.problemId){
        parent.postMessage({...common,...current,type:'DISCONNECTED'},parentOrigin);current=undefined;
      }
    });
    parent.postMessage({...common,type:'INITIALIZED'},parentOrigin);
  `+'</script>';
  return {entry,respond(raw){
    const url=new URL(raw);if(url.origin!==ROCKDEV_DRAWPILE_ORIGIN)return;
    if(url.pathname==='/drawpile/workflow-assets.json')return {body:Buffer.from(JSON.stringify(manifest)),type:'application/json'};
    if(url.pathname===manifest.entryPath)return {body:Buffer.from(html),type:'text/html'};
    throw Error('Unrecognized synthetic editor resource: '+url.pathname);
  }};
}
