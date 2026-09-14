import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installNationalSeed} from './seed.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
test('national seed recovers an unpublished copy and preserves published source bytes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'national-seed-')),source=join(root,'source'),output=join(root,'output');
  try{
    await mkdir(join(source,'national','sources'),{recursive:true,mode:0o700});await mkdir(join(output,'national','sources'),{recursive:true,mode:0o700});
    const bytes=Buffer.alloc(1048577,17),relative='national/sources/tile.tif';await writeFile(join(source,relative),bytes);
    const manifest={contract:'topomare.rockdev.national-data-seed.v1',files:[{byteSize:bytes.length,path:relative,sha256:sha(bytes)}],schemaVersion:1};
    const encoded=JSON.stringify(manifest),checksum=sha(encoded);await writeFile(join(source,'seed.json'),encoded);
    await writeFile(join(output,relative+'.seed-partial'),'interrupted unpublished bytes',{mode:0o600});
    const receipt=await installNationalSeed(source,output,checksum);assert.equal(receipt.files,1);assert.equal(sha(await readFile(join(output,relative))),sha(bytes));
    assert.deepEqual(await installNationalSeed(source,output,checksum),receipt);
    await chmod(join(output,relative),0o600);await writeFile(join(output,relative),Buffer.alloc(bytes.length,18));
    await assert.rejects(installNationalSeed(source,output,checksum),/checksum differs/);
    assert.equal(sha(await readFile(join(output,relative))),sha(Buffer.alloc(bytes.length,18)));
    await assert.rejects(installNationalSeed(source,output,'0'.repeat(64)),/manifest identity differs/);
  }finally{await rm(root,{recursive:true,force:true});}
});
