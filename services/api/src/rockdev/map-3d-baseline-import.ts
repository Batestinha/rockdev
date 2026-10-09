import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {MAP_3D_MONTHLY_DEFAULTS,Map3DBaselineRequestSchema} from '@topomare/rockdev-contracts';

// Non-human audit subject for this root-only application operator. It is not
// an IAM identity and has no browser, provider, review or Catalog authority.
export const MAP_3D_BASELINE_OPERATOR='e0c1b82c-2455-47ae-b26f-17f3732726e2';
const ImportSchema=z.object({schemaVersion:z.literal(1),
  baselines:z.array(Map3DBaselineRequestSchema).length(2),
}).strict();
export function parseMap3DBaselineImport(bytes:Buffer,expectedSha256:string){
  if(bytes.length<2||bytes.length>16384||!/^[a-f0-9]{64}$/.test(expectedSha256)||
    createHash('sha256').update(bytes).digest('hex')!==expectedSha256)
    throw Error('Baseline import size or approved digest differs');
  const input=ImportSchema.parse(JSON.parse(bytes.toString('utf8')));
  if(new Set(input.baselines.map(b=>b.provider)).size!==2||new Set(input.baselines.map(b=>b.requestId)).size!==2)
    throw Error('One distinct request per provider is required');
  return input.baselines.map(b=>{
    if(b.monthlyLimit>MAP_3D_MONTHLY_DEFAULTS[b.provider])throw Error('Free monthly allowance exceeded');
    return Map3DBaselineRequestSchema.parse({...b,
      provenance:`Root-only Rockdev budget operator ${MAP_3D_BASELINE_OPERATOR}; approved input sha256:${expectedSha256}; ${b.provenance}`});
  });
}
export async function readPrivateOperatorFile(filename:string,maximum:number){
  if(!isAbsolute(filename))throw Error('Operator input must use an absolute path');
  const handle=await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.uid!==0||before.nlink!==1||(before.mode&0o077)!==0||before.size<1||before.size>maximum)
      throw Error('Operator input must be one bounded root-owned private file');
    const bytes=Buffer.alloc(maximum+1);
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0);
    const after=await handle.stat();
    if(bytesRead!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)
      throw Error('Operator input changed during its bounded read');
    return bytes.subarray(0,bytesRead);
  }finally{await handle.close();}
}
