import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {RockdevDrawpileWorkflowAssetsSchema,ROCKDEV_DRAWPILE_BRIDGE_CONTRACT} from '@topomare/rockdev-contracts';
import {isolatedBrowserHeaders,workspaceDrawpileBoundary} from '../tests/workspace-drawpile-boundary.mjs';

test('owned editor boundary exposes only the pinned manifest and synthetic bridge, never a native-engine result',()=>{
  const boundary=workspaceDrawpileBoundary('http://127.0.0.1:12345'),entry=new URL(boundary.entry);
  const manifest=RockdevDrawpileWorkflowAssetsSchema.parse(JSON.parse(boundary.respond(entry.origin+'/drawpile/workflow-assets.json').body));
  assert.equal(boundary.entry,entry.origin+manifest.entryPath);
  assert.match(boundary.respond(boundary.entry).body.toString(),/no native drawing engine/);
  assert.equal(boundary.respond('https://unrelated.invalid/index.html'),undefined);
  assert.throws(()=>boundary.respond(entry.origin+'/unrecognized.js'),/Unrecognized/);
  assert.equal(isolatedBrowserHeaders['Cross-Origin-Embedder-Policy'],'require-corp');
  assert.equal(isolatedBrowserHeaders['Cross-Origin-Opener-Policy'],'same-origin');
});

test('synthetic child requires the exact parent, origin, workflow and launch identities',()=>{
  const parentOrigin='http://127.0.0.1:12345',boundary=workspaceDrawpileBoundary(parentOrigin);
  const html=boundary.respond(boundary.entry).body.toString(),script=html.match(/<script>([\s\S]*)<\/script>/)[1];
  const messages=[],parent={postMessage:(message,origin)=>messages.push({message:JSON.parse(JSON.stringify(message)),origin})};
  let receive;
  const location=new URL(boundary.entry+'?workflow=owned-workflow');
  runInNewContext(script,{URL,parent,location,addEventListener:(type,handler)=>{assert.equal(type,'message');receive=handler;}});
  const common={schemaVersion:1,contract:ROCKDEV_DRAWPILE_BRIDGE_CONTRACT,workflowId:'owned-workflow'};
  assert.deepEqual(messages,[{message:{...common,type:'INITIALIZED'},origin:parentOrigin}]);
  const open={...common,type:'OPEN',launchId:'owned-launch',problemId:'owned-problem',
    editorUrl:boundary.entry+'?launch=owned-launch&problem=owned-problem'};
  const send=(data,overrides={})=>receive({source:parent,origin:parentOrigin,data,...overrides});
  send(open,{source:{}});send(open,{origin:'https://unexpected.invalid'});
  send({...open,workflowId:'other'});send({...open,schemaVersion:2});send({...open,launchId:'other'});
  send({...open,editorUrl:'https://unexpected.invalid/?launch=owned-launch&problem=owned-problem'});
  assert.equal(messages.length,1);
  send(open);assert.deepEqual(messages[1],{message:{...common,launchId:'owned-launch',problemId:'owned-problem',type:'CANVAS_READY'},origin:parentOrigin});
  send({...common,type:'DISCONNECT',launchId:'other',problemId:'owned-problem'});assert.equal(messages.length,2);
  send({...common,type:'DISCONNECT',launchId:'owned-launch',problemId:'owned-problem'});
  assert.deepEqual(messages[2],{message:{...common,launchId:'owned-launch',problemId:'owned-problem',type:'DISCONNECTED'},origin:parentOrigin});
});
