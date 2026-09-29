import {constants} from 'node:fs';
import {open,realpath,mkdir,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join,dirname,isAbsolute,resolve} from 'node:path';
import {GeologyDataReleaseSchema,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../services/api/src/database.js';
import {DiscoveryArtifactStore} from '../services/api/src/rockdev/discovery-artifact-store.js';
import {importGeologyDataRelease,activateGeologyDataRelease} from '../services/api/src/rockdev/published-geology-service.js';

const [bundle,expected,activate]=process.argv.slice(2);
if(!bundle||!isAbsolute(bundle)||!expected?.match(/^[a-f0-9]{64}$/u)||(activate&&activate!=='--activate'))
  throw Error('Use an absolute image bundle, reviewed manifest file SHA-256 and optional --activate');
const bundleRoot:string=bundle;
const credential=process.env.ROCKDEV_DATABASE_URL_FILE,root=process.env.ROCKDEV_DISCOVERY_DATA_ROOT;
if(!credential||!isAbsolute(credential)||!root||!isAbsolute(root))throw Error('Owned storage and private Rockdev operator credential file required');
const storageRoot:string=root;
const secret=await open(credential,constants.O_RDONLY|constants.O_NOFOLLOW);let connectionString:string;
try{const info=await secret.stat();if(!info.isFile()||info.size<32||info.size>4096||(info.mode&0o077)!==0)throw Error('Operator credential must be private and bounded');
  connectionString=(await secret.readFile('utf8')).trim();}finally{await secret.close();}
let database:URL;
try{database=new URL(connectionString);}catch{throw Error('The private Rockdev operator credential is invalid');}
const mode=process.env.ROCKDEV_DEPLOYMENT_MODE??'development';
if(mode==='production'&&(database.protocol!=='postgresql:'||database.hostname!=='database'||database.port!=='5432'||database.pathname!=='/rockdev'||database.username!=='rockdev_owner'||process.getuid?.()!==0))
  throw Error('Production data installation requires the one-time Rockdev owner boundary');
if(mode!=='production'&&(mode!=='development'||database.hostname!=='127.0.0.1'||database.port!=='55487'||database.pathname!=='/rockdev'))
  throw Error('Development data installation requires the isolated Rockdev database');
if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
if(await realpath(bundle)!==resolve(bundle))throw Error('Data bundle cannot contain symlinks');
const handle=await open(join(bundle,'release.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let bytes:Buffer;
try{const info=await handle.stat();if(!info.isFile()||info.size<1||info.size>1024**2)throw Error('Geology manifest exceeds its bound');bytes=await handle.readFile();}finally{await handle.close();}
if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Geology manifest file checksum changed');
const release=GeologyDataReleaseSchema.parse(JSON.parse(bytes.toString('utf8'))),store=new DiscoveryArtifactStore(root);
async function retain(artifact:DiscoveryArtifact){
  if(artifact.key!==`discovery/artifacts/sha256/${artifact.sha256.slice(0,2)}/${artifact.sha256}`)throw Error('Geology artifact must be content-addressed');
  try{await store.verify(artifact);return;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const target=join(storageRoot,artifact.key),directory=dirname(target);await mkdir(directory,{recursive:true,mode:0o700});
  if(await realpath(directory)!==directory)throw Error('Geology storage directory contains a symlink');
  const source=await open(join(bundleRoot,'artifacts',artifact.key),constants.O_RDONLY|constants.O_NOFOLLOW),temporary=target+'.partial-'+randomUUID();
  const output=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{
    const info=await source.stat();
    if(!info.isFile()||info.size!==artifact.byteSize)throw Error('Geology artifact size changed');
    let copied=0;const digest=createHash('sha256');
    for await(const chunk of source.createReadStream({autoClose:false,highWaterMark:1024**2})){
      copied+=chunk.length;if(copied>artifact.byteSize)throw Error('Geology artifact grew during installation');digest.update(chunk);await output.writeFile(chunk);
    }
    if(copied!==artifact.byteSize||digest.digest('hex')!==artifact.sha256)throw Error('Geology artifact checksum changed');
    await output.sync();await output.close();
    try{await link(temporary,target);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;await store.verify(artifact);}
    const parent=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY);try{await parent.sync();}finally{await parent.close();}
  }finally{await source.close();await output.close().catch(()=>undefined);await unlink(temporary).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});}
}
await retain(release.artifact);await retain(release.sourceEvidence);
const pool=createDatabasePool(connectionString);
try{
  const result=await importGeologyDataRelease(pool,release,store);
  if(activate)await activateGeologyDataRelease(pool,result.id);
  process.stdout.write(JSON.stringify({...result,activated:Boolean(activate),units:release.unitCount,tiles:release.tileCount,
    bytes:release.artifact.byteSize,manifestSha256:release.manifestSha256})+'\n');
}finally{await pool.end();}
