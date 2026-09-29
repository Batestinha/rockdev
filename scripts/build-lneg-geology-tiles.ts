import {DatabaseSync} from 'node:sqlite';
import {createReadStream,constants} from 'node:fs';
import {open,copyFile,mkdir,stat,readFile,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {spawn} from 'node:child_process';
import {join,isAbsolute,dirname} from 'node:path';
import {GeologyDataReleaseSchema,canonicalJson,ROCK_TYPE_TAXONOMY_VERSION,buildRockTypeIndex,classifyRockTypeUnit,ROCK_TYPE_TREE} from '@topomare/rockdev-contracts';
import {GeologySnapshot} from '../services/api/src/rockdev/geology-snapshot.js';
import {RockTypeService} from '../services/api/src/rockdev/rock-type-service.js';
import {MemoryBoundedCache} from '../services/api/src/rockdev/memory-bounded-cache.js';
import {coverageBytes,type Coverage} from '../services/api/src/rockdev/lneg-ogc-coverage.js';

const [directory,mode='build',workerArg,workersArg]=process.argv.slice(2);
if(!directory||!isAbsolute(directory))throw Error('An absolute geology build directory is required');
const staging=join(directory,'geology.staging.sqlite');
const hashFile=async(file:string)=>{
  const digest=createHash('sha256');for await(const chunk of createReadStream(file))digest.update(chunk);
  return digest.digest('hex');
};
if(mode==='build'){
  try{
    const release=GeologyDataReleaseSchema.parse(JSON.parse(await readFile(join(directory,'release.json'),'utf8')));
    for(const artifact of [release.artifact,release.sourceEvidence]){
      const path=join(directory,'artifacts',artifact.key);
      if((await stat(path)).size!==artifact.byteSize||await hashFile(path)!==artifact.sha256)throw Error('Completed geology release changed');
    }
    const snapshot=new GeologySnapshot(join(directory,'artifacts',release.artifact.key));
    try{snapshot.verify(release);}finally{snapshot.close();}
    process.stdout.write(JSON.stringify({id:release.id,complete:true,resumed:true})+'\n');process.exit(0);
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}
const compilerSha256=createHash('sha256').update(canonicalJson({renderer:buildRockTypeIndex.toString(),
  classifier:classifyRockTypeUnit.toString(),service:RockTypeService.toString(),reader:GeologySnapshot.toString(),
  taxonomy:ROCK_TYPE_TREE,node:process.versions.node,sourceFiles:await Promise.all([
    'packages/contracts/src/rockdev-rock-types.ts','scripts/build-lneg-geology-source.py',
    'scripts/prepare-lneg-geology-coverage.py','services/api/src/rockdev/lneg-ogc-coverage.ts',
    'services/api/src/rockdev/memory-bounded-cache.ts',
  ].map(hashFile))})).digest('hex');
const writer=new DatabaseSync(staging);writer.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=30000; PRAGMA cache_size=-4096; PRAGMA synchronous=FULL');
const metadata=(key:string)=>JSON.parse(String(writer.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value));
if(metadata('source_complete')!==true)throw Error('Complete acquisition is required before building tiles');
if(metadata('coverage_complete')!==true)throw Error('The polygon coverage proof is required before building tiles');
if(mode==='worker'){
  if(metadata('compiler_sha256')!==compilerSha256)throw Error('Geology build compiler changed; restart the build with consistent code');
  const worker=Number(workerArg),workers=Number(workersArg);
  if(!Number.isInteger(worker)||!Number.isInteger(workers)||worker<0||worker>=workers||workers>8)throw Error('Invalid geology worker partition');
  const snapshot=new GeologySnapshot(staging);
  // Off-host workers have a larger heap than the API. Keep a source window's
  // original objects available even when it exceeds the renderer's API cache.
  const coverageCache=new MemoryBoundedCache<Coverage>(128*1024**2,96);
  const service=new RockTypeService({forBounds:async(bounds,scale)=>{
    const key=`${scale}:${canonicalJson(bounds)}`,hit=coverageCache.get(key);
    if(hit)return hit;
    const coverage=await snapshot.forBounds(bounds,scale);
    coverageCache.set(key,coverage,coverageBytes(coverage));return coverage;
  }});
  let completed=0;
  try{
    // Finish each zoom-11 source window before moving on. The renderer can
    // reuse its bounded polygon cache for all descendants of that window.
    const windows=writer.prepare(`SELECT DISTINCT z,x/(1 << max(0,z-11)) sx,y/(1 << max(0,z-11)) sy
      FROM tiles WHERE packet IS NULL AND (x+y) % ? = ? ORDER BY z,sx,sy`).all(workers,worker);
    for(const window of windows){
      const z=Number(window.z),factor=2**Math.max(0,z-11),west=Number(window.sx)*factor,north=Number(window.sy)*factor;
      let cursor:[number,number,number]=[-1,-1,-1];
      while(true){
        const rows=writer.prepare(`SELECT z,x,y FROM tiles WHERE z=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?
          AND (z,x,y)>(?,?,?) AND packet IS NULL AND (x+y) % ? = ? ORDER BY z,x,y LIMIT 64`)
          .all(z,west,west+factor-1,north,north+factor-1,...cursor,workers,worker);
        if(!rows.length)break;
        const prepared:Array<{row:typeof rows[number];bytes:Buffer}>=[];
        for(const row of rows){
          const packet=await service.tile(row),bytes=gzipSync(Buffer.from(JSON.stringify(packet)),{level:6});
          prepared.push({row,bytes});
          if(++completed%1000===0)process.stdout.write(JSON.stringify({worker,completed})+'\n');
        }
        writer.exec('BEGIN IMMEDIATE');
        try{
          const save=writer.prepare('UPDATE tiles SET packet=? WHERE z=? AND x=? AND y=? AND packet IS NULL');
          for(const {row,bytes} of prepared)save.run(bytes,row.z!,row.x!,row.y!);
          writer.exec('COMMIT');
          const last=prepared.at(-1)!.row;
          cursor=[Number(last.z),Number(last.x),Number(last.y)];
        }catch(error){writer.exec('ROLLBACK');throw error;}
      }
    }
  }finally{snapshot.close();writer.close();}
  process.stdout.write(JSON.stringify({worker,completed,finished:true})+'\n');
}else if(mode==='build'){
  const sourceCheck=spawn('python3',['scripts/build-lneg-geology-source.py',directory,'--verify'],{stdio:'inherit'});
  if(await new Promise((resolve,reject)=>{sourceCheck.on('error',reject);sourceCheck.on('exit',resolve);})!==0)
    throw Error('Retained source acquisition failed integrity verification');
  const previous=writer.prepare('SELECT value FROM metadata WHERE key=?').get('compiler_sha256');
  if(!previous||JSON.parse(String(previous.value))!==compilerSha256){
    writer.exec('BEGIN');writer.exec('UPDATE tiles SET packet=NULL');
    writer.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('compiler_sha256',JSON.stringify(compilerSha256));writer.exec('COMMIT');
  }
  writer.prepare('INSERT OR IGNORE INTO metadata VALUES(?,?)').run('taxonomy_version',JSON.stringify(ROCK_TYPE_TAXONOMY_VERSION));
  writer.prepare('INSERT OR IGNORE INTO metadata VALUES(?,?)').run('build_created_at',JSON.stringify(new Date().toISOString()));
  if(metadata('taxonomy_version')!==ROCK_TYPE_TAXONOMY_VERSION)throw Error('Resume requires the same rock-type taxonomy');
  writer.exec('BEGIN');
  try{
    const insert=writer.prepare('INSERT OR IGNORE INTO tiles(z,x,y) VALUES(?,?,?)');
    const cells=writer.prepare('SELECT x,y FROM source_coverage ORDER BY x,y').all();
    for(let z=8;z<=15;z++){
      if(z<=11){
        const factor=2**(11-z),parents=new Set(cells.map(cell=>`${Math.floor(Number(cell.x)/factor)}/${Math.floor(Number(cell.y)/factor)}`));
        for(const parent of parents){const [x,y]=parent.split('/').map(Number);insert.run(z,x!,y!);}
      }else{
        const factor=2**(z-11);
        for(const cell of cells)for(let dx=0;dx<factor;dx++)for(let dy=0;dy<factor;dy++)
          insert.run(z,Number(cell.x)*factor+dx,Number(cell.y)*factor+dy);
      }
    }
    const expected=Number(writer.prepare('SELECT count(*) count FROM tiles').get()!.count);
    if(expected>2000000)throw Error('Geology build exceeds two million tiles');
    writer.exec('COMMIT');process.stdout.write(JSON.stringify({expectedTiles:expected})+'\n');
  }catch(error){writer.exec('ROLLBACK');throw error;}
  writer.close();
  const workers=Number(workerArg??4);
  if(!Number.isInteger(workers)||workers<1||workers>8)throw Error('Use one to eight off-host build workers');
  const children=Array.from({length:workers},(_,i)=>spawn(process.execPath,['--max-old-space-size=512','--import','tsx',
    'scripts/build-lneg-geology-tiles.ts',directory,'worker',String(i),String(workers)],{stdio:['ignore','inherit','inherit']}));
  const codes=await Promise.all(children.map(child=>new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);})));
  if(codes.some(code=>code!==0))throw Error('Geology tile build failed; retained source and completed tiles can be resumed');
  const seal=new DatabaseSync(staging);seal.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE; VACUUM');seal.close();
  const retain=async(file:string,mediaType:string)=>{
    const sha256=await hashFile(file),byteSize=(await stat(file)).size,key=`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`;
    const target=join(directory,'artifacts',key);await mkdir(dirname(target),{recursive:true});
    const temporary=target+'.partial-'+randomUUID();await copyFile(file,temporary,constants.COPYFILE_EXCL);
    try{
      const handle=await open(temporary,constants.O_RDONLY);try{await handle.sync();}finally{await handle.close();}
      try{await link(temporary,target);}catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
        if((await stat(target)).size!==byteSize||await hashFile(target)!==sha256)throw Error('Retained immutable geology artifact changed');
      }
      const parent=await open(dirname(target),constants.O_RDONLY|constants.O_DIRECTORY);
      try{await parent.sync();}finally{await parent.close();}
    }finally{await unlink(temporary);}
    return {key,sha256,byteSize,mediaType};
  };
  const sourceArchive=join(directory,'source-evidence.tar.gz');
  const tar=spawn('tar',['--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner','-czf',sourceArchive,'-C',directory,'source'],{stdio:'inherit'});
  if(await new Promise((resolve,reject)=>{tar.on('error',reject);tar.on('exit',resolve);})!==0)throw Error('Source evidence archive failed');
  const artifact=await retain(staging,'application/vnd.sqlite3'),sourceEvidence=await retain(sourceArchive,'application/gzip');
  const target=join(directory,'artifacts',artifact.key);
  const finished=new GeologySnapshot(target);
  try{
    const content={schemaVersion:1 as const,contract:'topomare.rockdev.geology-data-release.v1' as const,
      createdAt:finished.metadata('build_created_at'),observedAt:finished.observedAt,sourceDigest:finished.metadata('source_digest'),
      taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,minimumZoom:8 as const,maximumZoom:15 as const,
      bounds:finished.bounds,collections:finished.metadata('collections'),
      unitCount:finished.db.prepare('SELECT count(*) count FROM units').get()!.count,
      tileCount:finished.db.prepare('SELECT count(*) count FROM tiles').get()!.count,
      coverageCellCount:finished.db.prepare('SELECT count(*) count FROM source_coverage').get()!.count,
      coverageDigest:finished.metadata('coverage_digest'),artifact,sourceEvidence};
    Object.assign(content,{compilerSha256});
    const packet=GeologyDataReleaseSchema.parse({id:finished.metadata('id'),
      manifestSha256:createHash('sha256').update(canonicalJson(content)).digest('hex'),...content});
    finished.verify(packet);
    const manifest=join(directory,'release.json'),temporary=manifest+'.partial-'+randomUUID();
    const handle=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o444);
    try{
      try{await handle.writeFile(canonicalJson(packet)+'\n');await handle.sync();}finally{await handle.close();}
      await link(temporary,manifest);
      const parent=await open(directory,constants.O_RDONLY|constants.O_DIRECTORY);
      try{await parent.sync();}finally{await parent.close();}
    }finally{await unlink(temporary);}
    process.stdout.write(JSON.stringify({id:packet.id,tileCount:packet.tileCount,unitCount:packet.unitCount,byteSize:artifact.byteSize,sha256:artifact.sha256,sourceEvidenceBytes:sourceEvidence.byteSize,manifestSha256:packet.manifestSha256})+'\n');
  }finally{finished.close();}
}else{writer.close();throw Error('Choose build or worker');}
