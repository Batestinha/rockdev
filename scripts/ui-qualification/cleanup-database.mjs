// Cleanup accepts one exact creation receipt, including its ownership label.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const path=resolve(process.argv[2]??'');assert(process.argv[2]);
const receipt=JSON.parse(await readFile(path,'utf8'));
assert(receipt.owner==='rockdev-ui-qualification'&&['docker','podman'].includes(receipt.engine));
const run=(args)=>new Promise((done,reject)=>{
  const child=spawn(receipt.engine,args,{stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',data=>{stdout+=data;if(stdout.length>65536)child.kill();});
  child.stderr.on('data',data=>{stderr+=data;if(stderr.length>65536)child.kill();});
  child.once('error',reject);child.once('exit',code=>done({code,stdout,stderr}));
});
if(receipt.containerCreated&&!receipt.containerRemoved){
  const result=await run(['inspect','--format','{{json .Config.Labels}}',receipt.container]);
  if(result.code===0){
    assert(JSON.parse(result.stdout)['topomare.ui-qualification.owner']===receipt.token,'Container ownership label changed; preserve it');
    const removed=await run(['rm','--force',receipt.container]);assert.equal(removed.code,0,removed.stderr);
  }else assert(/no such|does not exist|no container with/u.test(result.stderr.toLowerCase()),result.stderr);
  receipt.containerRemoved=true;
}
if(!receipt.imagePreexisting&&receipt.imageId&&!receipt.imageRemoved){
  const references=await run(['ps','-aq','--filter',`ancestor=${receipt.imageId}`]);assert.equal(references.code,0,references.stderr);
  const tags=await run(['image','inspect','--format','{{json .RepoTags}}',receipt.imageId]);
  if(tags.code===0){
    const sharedTags=JSON.parse(tags.stdout)??[];
    if(!references.stdout.trim()&&sharedTags.length===0){
      const removed=await run(['rmi',receipt.imageId]);assert.equal(removed.code,0,removed.stderr);receipt.imageRemoved=true;
    }else receipt.imageRetention={reason:'Image has references or tags outside this task',removalCondition:'Referencing owners release their containers and tags'};
  }else {
    assert(/no such|does not exist|image not known/u.test(tags.stderr.toLowerCase()),tags.stderr);
    receipt.imageRemoved=true;
  }
}
await writeFile(path,JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify({container:receipt.container,containerRemoved:receipt.containerRemoved,imageRemoved:receipt.imageRemoved??false}));
