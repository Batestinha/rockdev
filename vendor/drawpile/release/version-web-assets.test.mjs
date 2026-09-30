import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import {versionDrawpileWebAssets} from './version-web-assets.mjs';
test('application versions retain exact bytes, compressed assets and previous release paths',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdev-drawpile-assets-'));
  try{
    const names=['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js'];
    for(const name of names)await writeFile(join(root,name),name==='index.html'?'<html data-cachebuster="old"><title>Drawpile</title><script src="init.js?cachebuster=old"></script></html>':`fixture:${name}`);
    const first=await versionDrawpileWebAssets(root);assert.equal(first.applicationSha256,createHash('sha256').update(JSON.stringify(first.files)).digest('hex'));
    for(const file of first.files){const bytes=await readFile(join(root,first.entryPath.replace('/drawpile/','').replace('index.html',file.name)));
      assert.equal(bytes.length,file.byteSize);assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256);
      if(file.name==='assets.bundle'||file.name==='drawpile.wasm')assert.deepEqual(gunzipSync(await readFile(join(root,`releases/${first.applicationSha256}/${file.name}.gz`))),bytes);
    }
    const immutable=await readFile(join(root,`releases/${first.applicationSha256}/init.js`));
    assert.deepEqual(await versionDrawpileWebAssets(root),first);
    await writeFile(join(root,'init.js'),'changed fixture');const second=await versionDrawpileWebAssets(root);
    assert.notEqual(second.applicationSha256,first.applicationSha256);assert.deepEqual(await readFile(join(root,`releases/${first.applicationSha256}/init.js`)),immutable);
  }finally{await rm(root,{recursive:true,force:true});}
});
