import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {isAbsolute,join,relative} from 'node:path';
import {ApproachNetworkShardSchema,ApproachSnapError,canonicalJson,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';

/** Bound allocation before reading a retained, digest-qualified geographic shard. */
export async function readPinnedApproachShard(mapStoreRoot:string,manifest:ApproachNetworkManifest,shardId:string){
  const descriptor=manifest.shards.find(s=>s.shardId===shardId);
  if(!descriptor)throw new ApproachSnapError('MISSING_COVERAGE','This shard is absent from the saved network release');
  const root=await realpath(mapStoreRoot),path=join(root,descriptor.path);
  const resolved=await realpath(path).catch(error=>{
    if((error as NodeJS.ErrnoException).code==='ENOENT')throw new ApproachSnapError('MISSING_COVERAGE',
      'Restore this saved network coverage, or explicitly switch the section to Free');throw error;
  });
  const inside=relative(root,resolved);
  if(inside.startsWith('..')||isAbsolute(inside)||resolved!==path)throw Error('Network shard path contains a symlink or leaves the immutable map store');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.size!==descriptor.byteSize||before.size>16_777_216)throw Error('Network shard differs from its immutable size');
    const bytes=Buffer.alloc(descriptor.byteSize);let offset=0;
    while(offset<bytes.length){const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)throw Error('Network shard is truncated');offset+=bytesRead;}
    const after=await handle.stat(),sha256=createHash('sha256').update(bytes).digest('hex');
    if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||sha256!==descriptor.sha256)
      throw Error('Network shard checksum changed from its pinned manifest');
    const shard=ApproachNetworkShardSchema.parse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes)));
    if(shard.releaseId!==manifest.releaseId||shard.shardId!==descriptor.shardId||canonicalJson(shard.bounds)!==canonicalJson(descriptor.bounds))
      throw Error('Network shard identity differs from its immutable descriptor');
    return {shard,bytes,sha256};
  }finally{await handle.close();}
}
