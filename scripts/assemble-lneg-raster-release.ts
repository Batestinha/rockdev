import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {copyFile,mkdir,open,readFile,realpath,rename,stat} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {z} from 'zod';
import {canonicalJson,LnegLocalMapSchema,LnegRasterReleaseSchema} from '@topomare/rockdev-contracts';

const [auditPath,storeRoot,outputPath,...intakePaths]=process.argv.slice(2);
if(!auditPath?.startsWith('/')||!storeRoot?.startsWith('/')||!outputPath?.startsWith('/')||intakePaths.length<3||
  intakePaths.some(path=>!path.startsWith('/')))
  throw Error('Usage: assemble-lneg-raster-release.ts <coverage-audit.json> <artifact-store-root> <output.json> <intake...>');
const readBounded=async(path:string)=>{
  if(await realpath(path)!==resolve(path))throw Error('LNEG intake path contains a symlink');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const info=await handle.stat();if(!info.isFile()||info.size<1||info.size>16*1024**2)
    throw Error('LNEG intake exceeds 16 MiB');
    return await handle.readFile();
  }finally{await handle.close();}
};
const auditBytes=await readBounded(auditPath);
const audit=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.lneg-coverage-audit.v1'),
  observedAt:z.string().datetime({offset:true}),maps:z.array(z.object({id:z.string(),scale:z.union([z.literal(50000),
    z.literal(200000),z.literal(1000000)]),matched:z.boolean(),featureCount:z.number().int().nonnegative()}).passthrough()),
  deferred:z.array(z.object({id:z.string(),matched:z.boolean()}).passthrough())}).passthrough()
  .parse(JSON.parse(auditBytes.toString('utf8')));
const packetSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.lneg-map-intake.v1'),
  maps:z.array(LnegLocalMapSchema),deferred:z.array(z.object({code:z.string()}).passthrough())}).passthrough();
const maps=[] as z.infer<typeof LnegLocalMapSchema>[];
const deferred=new Set<string>();
for(const path of intakePaths){const packet=packetSchema.parse(JSON.parse((await readBounded(path)).toString('utf8')));
  maps.push(...packet.maps);
  for(const item of packet.deferred)deferred.add(`deferred-${item.code}`);
}
const ids=new Set(maps.map(map=>map.id));
if(ids.size!==maps.length||new Set(audit.maps.map(map=>map.id)).size!==audit.maps.length||
  ids.size!==audit.maps.length||audit.maps.some(map=>!ids.has(map.id)||map.matched!==(map.featureCount>0)))
  throw Error('Coverage audit and intake map inventories differ');
if(audit.deferred.length!==deferred.size||audit.deferred.some(item=>!deferred.has(item.id)||item.matched))
  throw Error('A required local map is deferred or the deferred inventory differs');
const matched=new Map(audit.maps.map(item=>[item.id,item]));
const selected=maps.filter(map=>matched.get(map.id)?.matched&&matched.get(map.id)?.scale===map.scale);
if(new Set(selected.map(map=>map.scale)).size!==3)throw Error('All three LNEG scales require retained matching maps');
if(selected.length>500)throw Error('LNEG release exceeds its map budget');
const sha=createHash('sha256').update(auditBytes).digest('hex');
const key=`discovery/artifacts/sha256/${sha.slice(0,2)}/${sha}`;
const target=resolve(storeRoot,key);
await mkdir(dirname(target),{recursive:true});
try{const existing=await stat(target);if(!existing.isFile()||existing.size!==auditBytes.length||
  createHash('sha256').update(await readFile(target)).digest('hex')!==sha)throw Error('Retained coverage audit changed');}
catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  const temporary=`${target}.partial-${randomUUID()}`;
  await copyFile(auditPath,temporary,constants.COPYFILE_EXCL);
  await rename(temporary,target);
}
const content={schemaVersion:1 as const,contract:'topomare.rockdev.lneg-raster-release.v1' as const,
  createdAt:new Date().toISOString(),coverageAudit:{key,sha256:sha,byteSize:auditBytes.length,mediaType:'application/json'},
  coverageObservedAt:audit.observedAt,maps:selected};
const release=LnegRasterReleaseSchema.parse({id:randomUUID(),
  manifestSha256:createHash('sha256').update(canonicalJson(content)).digest('hex'),...content});
await mkdir(dirname(outputPath),{recursive:true});
const handle=await open(outputPath,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o444);
try{await handle.writeFile(JSON.stringify(release)+'\n');await handle.sync();}finally{await handle.close();}
const bytes=await readFile(outputPath);
process.stdout.write(JSON.stringify({id:release.id,maps:release.maps.length,byScale:Object.fromEntries([50000,200000,1000000]
  .map(scale=>[scale,release.maps.filter(map=>map.scale===scale).length])),manifestSha256:release.manifestSha256,
fileSha256:createHash('sha256').update(bytes).digest('hex')})+'\n');
