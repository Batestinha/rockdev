import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,constants} from 'node:fs';
import {mkdir,open,readFile,rename,rm,stat,writeFile,link} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import pg from 'pg';
import {z} from 'zod';
import {canonicalJson,RockdevMapCatalogSchema,NavigationDatasetSchema} from '@topomare/rockdev-contracts';
import {buildNavigationBundle} from '../build-navigation-bundle.js';
import {importGeographicSearch} from '../import-geographic-search.js';
import {exportGeographicSnapshot,installGeographicSnapshot} from '../geographic-snapshot-copy.js';
import {buildApproachNetworkArtifacts} from '../approach-network-artifacts.js';
import {boundedJson,providerResponse,runDatasetCommand} from './dataset-refresh-providers.js';
import type {BuildClaim} from './dataset-refresh-state.js';
import {refreshDgtScope} from './dataset-refresh-dgt.js';
import {openLocalPmtiles} from './local-pmtiles.js';
import {TileType} from 'pmtiles';

export const NATIVE_IMAGE='ghcr.io/valhalla/valhalla@sha256:18cb42988e03c70dc4bc4ca095a259ec4db5e5df928be65956fc1c64c280b47a';
export const OSM_STAGES=['acquire','outdoor-extract','outdoor-display','highways','trails','approaches','geographic-extract','geographic-classify','geographic-install','native-prepare','native-build','navigation-bundle','publish'] as const;
export function refreshStageResources(key:string,stage:string){
  return {memoryMiB:stage==='publish'||stage==='native-build'?2048:key==='osm-portugal'&&['outdoor-display','geographic-classify'].includes(stage)||key==='geology'&&stage==='tiles'?1536:768,
    growthGiB:key==='osm-portugal'?({acquire:2,'outdoor-extract':14,'outdoor-display':24,highways:4,trails:4,approaches:3,
      'geographic-extract':14,'geographic-classify':20,'geographic-install':12,'native-prepare':1,'native-build':12,'navigation-bundle':2,publish:10} as Record<string,number>)[stage]??2:
      key==='protomaps'?8:key==='geology'?8:2};
}
export async function fileBinding(path:string,maximum=16*1024**3){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await fd.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw Error('Unbounded dataset artifact');
    const hash=createHash('sha256');for await(const chunk of fd.createReadStream({autoClose:false}))hash.update(chunk);
    const after=await fd.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('Dataset artifact changed while hashing');
    return {sha256:hash.digest('hex'),byteSize:before.size};
  }finally{await fd.close();}
}
async function exists(path:string){return stat(path).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});}
async function save(path:string,value:unknown){await writeFile(path,canonicalJson(value)+'\n',{flag:'wx',mode:0o600});}
const scripts=resolve(new URL('..',import.meta.url).pathname);
const sourceReceipt=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),byteSize:z.number().int().positive(),md5:z.string(),url:z.string().url()}).strict();
export async function privateDatabase(file:string){
  const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await fd.stat();if(!s.isFile()||s.size>4096||(s.mode&0o077)!==0)throw Error('Private Rockdev credential file required');
    const value=(await fd.readFile('utf8')).trim(),u=new URL(value);if(u.protocol!=='postgresql:'||u.pathname!=='/rockdev')throw Error('Owned Rockdev database required');return value;
  }finally{await fd.close();}
}
export async function buildDatasetStage(claim:BuildClaim,root:string,pool:pg.Pool,signal:AbortSignal){
  if(claim.key==='orthophotos'||claim.key==='lidar')return refreshDgtScope(pool,claim);
  const work=join(root,'versions',claim.versionId),log=join(work,'build.log');await mkdir(work,{recursive:true,mode:0o700});
  const python=process.env.ROCKDEV_REFRESH_PYTHON??'/opt/geospatial/bin/python',tippecanoe='/opt/geospatial/bin/tippecanoe',pmtiles='/opt/geospatial/bin/pmtiles';
  const py=(script:string,args:string[])=>runDatasetCommand(python,[join(scripts,script),...args],signal,log);
  const ts=(script:string,args:string[])=>runDatasetCommand(process.execPath,['--import','tsx',join(scripts,script),...args],signal,log);
  const checkpoint={...claim.checkpoint},checkDirectory=claim.evidence.checkDirectory;
  if(checkDirectory!==undefined&&(typeof checkDirectory!=='string'||!checkDirectory.startsWith(join(root,'checks')+'/')||!/^[-a-f0-9]{36}$/u.test(checkDirectory.split('/').at(-1)!)))throw Error('Candidate check ownership is invalid');
  if(claim.key.startsWith('routes-')){
    if(typeof checkDirectory!=='string')throw Error('Complete authority check is missing');
    if(!await exists(join(checkDirectory,'receipt.json')))await py('import-authority-routes.py',['--source',claim.key.slice(7),'--output',checkDirectory,
      '--public-origin',process.env.ROCKDEV_PUBLIC_MAP_ORIGIN!,'--tippecanoe',tippecanoe,'--pmtiles',pmtiles,'--from-check']);
    return {next:'publish',checkpoint:{...checkpoint,artifactDirectory:checkDirectory},ready:true};
  }
  if(claim.key==='geology'){
    if(typeof checkDirectory!=='string')throw Error('Complete geology check is missing');
    if(claim.stage==='acquire'){await py('prepare-lneg-geology-coverage.py',[join(checkDirectory,'geology.staging.sqlite')]);return {next:'tiles',checkpoint,ready:false};}
    if(claim.stage==='tiles'){
      await ts('build-lneg-geology-tiles.ts',[checkDirectory,'build','1']);return {next:'publish',checkpoint:{...checkpoint,artifactDirectory:checkDirectory},ready:true};
    }
    throw Error('Unknown geology refresh stage');
  }
  if(claim.key==='protomaps'){
    const evidence=z.object({url:z.string().url(),key:z.string(),version:z.string()}).passthrough().parse(claim.evidence);
    if(new URL(evidence.url).origin!=='https://build.protomaps.com')throw Error('Unapproved Protomaps extract');
    const receipt=join(work,'archive.json');
    if(!await exists(receipt)){
      const partial=join(work,'protomaps.partial.pmtiles');await rm(partial,{force:true});
      await runDatasetCommand(pmtiles,['extract',evidence.url,partial,'--bbox=-31.7,29,-5.9,42.5','--maxzoom=15'],signal,log);
      await runDatasetCommand(pmtiles,['verify',partial],signal,log);
      const opened=await openLocalPmtiles(partial,4*1024**3);
      try{
        const h=opened.header,metadata=z.object({vector_layers:z.array(z.object({id:z.string()}).passthrough())}).passthrough().parse(await opened.archive.getMetadata());
        if(h.tileType!==TileType.Mvt||h.minZoom!==0||h.maxZoom!==15||h.minLon<-32||h.maxLon>-5||h.minLat<28||h.maxLat>43||
          !['roads','water','landuse','places','buildings'].every(id=>metadata.vector_layers.some(l=>l.id===id)))throw Error('Regional Protomaps schema, bounds or zoom range changed');
      }finally{await opened.close();}
      const binding=await fileBinding(partial,4*1024**3),fileName=`protomaps-${binding.sha256}.pmtiles`;
      await rename(partial,join(work,fileName));await save(receipt,{...binding,fileName,sourceVersion:`protomaps-${evidence.version}-${evidence.key.slice(0,8)}`});
    }
    return {next:'publish',checkpoint:{...checkpoint,artifactDirectory:work},ready:true};
  }
  if(claim.key!=='osm-portugal')throw Error('Dataset stage needs its acquisition adapter');
  const pbf=join(work,'portugal.osm.pbf'),receiptPath=join(work,'osm-input.json');
  if(claim.stage==='acquire'){
    const input=z.object({url:z.literal('https://download.geofabrik.de/europe/portugal-latest.osm.pbf'),md5:z.string().regex(/^[a-f0-9]{32}$/u),byteSize:z.number().int().min(1024**2).max(1024**3)}).passthrough().parse(claim.evidence);
    if(!await exists(receiptPath)){
      const partial=pbf+'.partial';await rm(partial,{force:true});const response=await providerResponse(input.url,signal);
      const fd=await open(partial,'wx',0o600),hash=createHash('sha256'),md5=createHash('md5');let bytes=0;
      try{for await(const chunk of response.body!){signal.throwIfAborted();bytes+=chunk.byteLength;if(bytes>input.byteSize)throw Error('OSM input exceeded checked size');
        hash.update(chunk);md5.update(chunk);await fd.write(chunk);}await fd.sync();}finally{await fd.close();}
      if(bytes!==input.byteSize||md5.digest('hex')!==input.md5){
        await pool.query("UPDATE rockdev.dataset_refresh_schedules SET next_check_at=clock_timestamp() WHERE key='osm-portugal' AND enabled");
        throw Error('OSM download differs from checked checksum; a fresh source check was queued');
      }
      await rename(partial,pbf);await save(receiptPath,{sha256:hash.digest('hex'),byteSize:bytes,md5:input.md5,url:input.url});
    }
  }else{
    const input=sourceReceipt.parse(await boundedJson(receiptPath));
    if(claim.stage==='outdoor-extract'||claim.stage==='geographic-extract'){
      const prefix=claim.stage==='outdoor-extract'?'outdoor':'geographic',receipt=join(work,prefix+'-extraction.json');
      if(!await exists(receipt)){
        const output=join(work,prefix+'.geojsonseq'),index=join(work,prefix+'.index');await rm(output,{force:true});await rm(index,{force:true});
        await py(prefix==='outdoor'?'extract-outdoor-features.py':'extract-geographic-search.py',['--source',pbf,'--source-url',input.url,'--source-sha256',input.sha256,
          '--output',output,'--receipt',receipt,'--node-index',index,'--heavy-lock',join(root,'extract.lock')]);
      }
    }else if(claim.stage==='outdoor-display'){
      const output=join(work,'outdoor');await mkdir(output,{recursive:true,mode:0o700});
      if(!await exists(join(output,'outdoor-receipt.json'))){for(const name of ['outdoor-display.geojsonseq','outdoor.pmtiles'])await rm(join(output,name),{force:true});
        await ts('build-outdoor-display.ts',[join(work,'outdoor.geojsonseq'),join(work,'outdoor-extraction.json'),output,tippecanoe]);}
    }else if(claim.stage==='highways'){
      const output=join(work,'highways');if(!await exists(join(output,'receipt.json'))){await rm(output,{recursive:true,force:true});await py('export-national-highways.py',['--input',pbf,'--output',output,'--node-index',join(work,'highways.index')]);}
    }else if(claim.stage==='trails'){
      const output=join(work,'trails');await mkdir(output,{recursive:true,mode:0o700});
      if(!await exists(join(output,'receipt.json')))await ts('build-national-trails.ts',[join(work,'highways'),output]);
      if(!await exists(join(output,'archive.json'))){
        const partial=join(output,'trails.partial.pmtiles');await rm(partial,{force:true});
        await runDatasetCommand(tippecanoe,['-o',partial,'-Z10','-z15','--no-feature-limit','--no-tile-size-limit',
          '-L','trails:'+join(output,'national-trails.geojsonseq'),'-L','trail_junctions:'+join(output,'national-junctions.geojsonseq')],signal,log);
        await runDatasetCommand(pmtiles,['verify',partial],signal,log);const binding=await fileBinding(partial,1024**3),fileName='national-trails-'+binding.sha256+'.pmtiles';
        await rename(partial,join(output,fileName));await save(join(output,'archive.json'),{...binding,fileName});
      }
    }else if(claim.stage==='approaches'){
      const output=join(work,'approach-map');await mkdir(output,{recursive:true,mode:0o700});
      const receiptPath=join(output,'approach-network',`osm-pedestrian-${input.sha256.slice(0,24)}-v1`,'build-receipt.json');
      if(!await exists(receiptPath))await rm(join(output,'approach-network',`osm-pedestrian-${input.sha256.slice(0,24)}-v1`),{recursive:true,force:true});
      checkpoint.approach=await exists(receiptPath)?await boundedJson(receiptPath):
        (await buildApproachNetworkArtifacts({sourceRoot:join(work,'highways'),mapStoreRoot:output,expectedSourceSha256:input.sha256})).receipt;
    }else if(claim.stage==='geographic-classify'){
      const credential=process.env.ROCKDEV_REFRESH_STAGING_DATABASE_URL_FILE;if(!credential)throw Error('Isolated classifier database is required');
      const staging=new pg.Pool({connectionString:await privateDatabase(credential),max:1});
      try{
        if(!(await staging.query("SELECT to_regclass('rockdev.geographic_search_snapshots') present")).rows[0]?.present)
          await staging.query(await readFile(join(scripts,'geographic-refresh-staging.sql'),'utf8'));
        if(!await exists(join(work,'geographic-copy','geographic-copy.receipt.json'))){
          const ready=(await staging.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active AND coverage->>'state'='READY' AND source_sha256=$1",[input.sha256])).rows[0];
          const imported=ready?{snapshot:{snapshotId:ready.snapshot_id}}:await importGeographicSearch(staging,join(work,'geographic.geojsonseq'),await boundedJson(join(work,'geographic-extraction.json')));
          await exportGeographicSnapshot(staging,imported.snapshot.snapshotId,join(work,'geographic-copy'),(await fileBinding(join(scripts,'geographic-snapshot-copy.ts'))).sha256);
        }
      }finally{await staging.end();}
    }else if(claim.stage==='geographic-install'){
      const receipt=await boundedJson(join(work,'geographic-copy','geographic-copy.receipt.json'));
      checkpoint.geographic=await installGeographicSnapshot(pool,join(work,'geographic-copy'),receipt,{activate:false});
    }else if(claim.stage==='native-prepare'){
      const native=join(work,'native');await mkdir(native,{recursive:true,mode:0o700});
      const config=JSON.parse(await readFile(join(root,'runtime','navigation-config.json'),'utf8'));
      config.mjolnir.tile_dir=join(native,'tiles');delete config.mjolnir.tile_extract;delete config.mjolnir.admin;delete config.mjolnir.timezone;
      if(!await exists(join(native,'build-config.json')))await save(join(native,'build-config.json'),config);
      const serving=structuredClone(config);serving.mjolnir.tile_dir='/graph/tiles';if(!await exists(join(native,'config.json')))await save(join(native,'config.json'),serving);
    }else if(claim.stage==='native-build'){
      const result=z.object({image:z.literal(NATIVE_IMAGE),sourceSha256:z.literal(input.sha256),complete:z.literal(true)}).strict().parse(await boundedJson(join(work,'native','external-result.json')));
      checkpoint.native=result;
    }else if(claim.stage==='navigation-bundle'){
      const catalog=RockdevMapCatalogSchema.parse(await boundedJson(join(root,'runtime','catalog.json'),8*1024**2));
      if(!('navigationDatasets' in catalog)||!catalog.navigationDatasets?.length)throw Error('Qualified navigation runtime is missing');
      const previous=NavigationDatasetSchema.parse(catalog.navigationDatasets[0]),native=join(work,'native'),output=join(work,'navigation');await mkdir(output,{recursive:true,mode:0o700});
      if(!await exists(join(output,'navigation-receipt.json'))){
        const locales=join(output,'locales');await mkdir(locales,{recursive:true,mode:0o700});
        const fileName=new URL(previous.bundle.url).pathname.split('/').at(-1)!;
        const bundle=await open(join(process.env.ROCKDEV_MAP_DATA_ROOT??'/maps',fileName),'r');let offset=0;
        try{for(const asset of previous.assets){if(asset.path.startsWith('locales/')){const bytes=Buffer.alloc(asset.byteSize),r=await bundle.read(bytes,0,bytes.length,offset);
            if(r.bytesRead!==bytes.length||createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw Error('Pinned navigation locale differs');
            await writeFile(join(locales,asset.path.slice(8)),bytes,{mode:0o600});}offset+=asset.byteSize;}}finally{await bundle.close();}
        const runtimePath='/opt/rockdev-refresh/valhalla_wasm.wasm';if((await fileBinding(runtimePath)).sha256!==previous.runtimeSha256)throw Error('Offline routing engine changed; requalify the engine');
        const extraction=z.object({snapshotAt:z.string()}).passthrough().parse(await boundedJson(join(work,'outdoor-extraction.json')));
        await buildNavigationBundle({graphRoot:join(native,'tiles'),outputRoot:output,configPath:join(native,'config.json'),localesRoot:locales,runtimePath,
          publicMapOrigin:process.env.ROCKDEV_PUBLIC_MAP_ORIGIN!,engineVersion:previous.engineVersion,graphBuilderVersion:previous.graphBuilderVersion,
          graphBuilderImageDigest:NATIVE_IMAGE.split('@')[1],osmTimestamp:extraction.snapshotAt,osmSha256:input.sha256,coverage:previous.coverage,graphBounds:previous.graphBounds});
        await save(join(native,'graph-receipt.json'),{sourceSha256:input.sha256,sourceTimestamp:extraction.snapshotAt,image:NATIVE_IMAGE});
      }
    }else throw Error('Unknown OSM refresh stage');
  }
  const index=OSM_STAGES.indexOf(claim.stage as typeof OSM_STAGES[number]),next=OSM_STAGES[index+1];
  if(!next)throw Error('OSM stage has no successor');return {next,checkpoint,ready:next==='publish'};
}
