/** Package a complete, already-built Valhalla graph; never select tiles by viewport. */
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readdir,lstat,readFile,rename} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {NavigationBoundsSchema,NavigationDatasetSchema,NavigationAssetSchema,IsoDateTimeSchema,Sha256Schema,canonicalJson} from '@topomare/rockdev-contracts';

const Input=z.object({graphRoot:z.string(),outputRoot:z.string(),configPath:z.string(),localesRoot:z.string(),
  publicMapOrigin:z.string().url(),engineVersion:z.string().min(1).max(120),runtimePath:z.string(),
  graphBuilderVersion:z.string().min(1).max(120),graphBuilderImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  osmTimestamp:IsoDateTimeSchema,osmSha256:Sha256Schema,coverage:NavigationBoundsSchema,graphBounds:NavigationBoundsSchema}).strict();
async function bounded(path:string,maximum:number){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw Error('Unbounded navigation input: '+path);
    const bytes=await file.readFile(),after=await file.stat();if(before.size!==bytes.length||before.mtimeMs!==after.mtimeMs)throw Error('Navigation input changed');return bytes;
  }finally{await file.close();}
}
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
/** RouteWasm 0.3.3 reports 4.0.0 but predates these native 3.9.1 config keys.
 * Its parser treats an unknown service-limit key as a costing profile. */
export function browserValhallaConfig(nativeConfig:Record<string,any>){
  const config=structuredClone(nativeConfig);
  delete config.service_limits.max_exclude_polygons_vertices;
  delete config.service_limits.auto_pedestrian;
  const pedestrian=config.service_limits.pedestrian;
  pedestrian.min_transit_walking_distance=pedestrian.min_multimodal_walking_distance??1;
  pedestrian.max_transit_walking_distance=pedestrian.max_multimodal_walking_distance??10000;
  delete pedestrian.min_multimodal_walking_distance;delete pedestrian.max_multimodal_walking_distance;
  config.mjolnir={...config.mjolnir,tile_url:'wasm://{tilePath}',max_cache_size:128*1024**2,
    concurrency:1,use_lru_mem_cache:true,lru_mem_cache_hard_control:true};
  config.loki.use_connectivity=false;config.loki.actions=['route','status'];
  for(const key of ['tile_dir','tile_extract','traffic_extract','admin','timezone','landmarks','transit_dir','transit_feeds_dir'])delete config.mjolnir[key];
  for(const key of ['max_reserved_labels_count','max_reserved_labels_count_astar','max_reserved_labels_count_bidir_astar'])config.thor[key]=100000;
  config.additional_data={};delete config.httpd;delete config.statsd;
  return config;
}
export async function buildNavigationBundle(raw:unknown){
  const input=Input.parse(raw);
  for(const path of [input.graphRoot,input.outputRoot,input.configPath,input.localesRoot,input.runtimePath])
    if(resolve(path)!==path||path==='/')throw Error('Use normalized absolute navigation paths');
  const graphFiles:string[]=[];
  async function walk(relative:string,depth:number){
    if(depth>4)throw Error('Graph hierarchy is too deep');
    const directory=join(input.graphRoot,relative);
    if(!(await lstat(directory)).isDirectory())throw Error('Graph directories must not be symlinks');
    for(const item of await readdir(directory,{withFileTypes:true})){
      const path=relative?relative+'/'+item.name:item.name;
      if(item.isDirectory()&&/^(?:[012]|\d{3})$/u.test(item.name))await walk(path,depth+1);
      else if(item.isFile()&&item.name.endsWith('.gph')){
        NavigationAssetSchema.shape.path.parse(path);graphFiles.push(path);
        if(graphFiles.length>8189)throw Error('Graph inventory exceeds its bound');
      }else throw Error('Unexpected file in immutable graph: '+path);
    }
  }
  await walk('',0);graphFiles.sort();
  const nativeConfig=JSON.parse((await bounded(input.configPath,1024**2)).toString('utf8'));
  // Routing requires only local graph bytes. Remove native filesystem/IPC bindings.
  if(input.engineVersion!=='4.0.0'||input.graphBuilderVersion!=='3.9.1')throw Error('Requalify configuration before changing the routing engine or graph builder');
  const config=browserValhallaConfig(nativeConfig);
  const generated=new Map<string,Buffer>([['config.json',Buffer.from(canonicalJson(config))]]);
  for(const language of ['en-US','pt-PT']){
    const bytes=await bounded(join(input.localesRoot,language+'.json'),1024**2);JSON.parse(bytes.toString('utf8'));generated.set('locales/'+language+'.json',bytes);
  }
  const path=join(input.outputRoot,'navigation.pending.nav'),file=await open(path,'wx',0o600),hash=createHash('sha256');
  const assets:z.infer<typeof NavigationAssetSchema>[]=[];let byteSize=0;
  try{for(const path of [...generated.keys(),...graphFiles]){
    const bytes=generated.get(path)??await bounded(join(input.graphRoot,path),64*1024**2);
    const asset=NavigationAssetSchema.parse({path,byteSize:bytes.length,sha256:sha(bytes)});
    byteSize+=bytes.length;if(byteSize>1024**3)throw Error('Navigation bundle exceeds 1 GiB');
    await file.write(bytes);hash.update(bytes);assets.push(asset);
  }await file.sync();}finally{await file.close();}
  const digest=hash.digest('hex'),fileName='navigation-'+digest+'.nav';
  const dataset=NavigationDatasetSchema.parse({schemaVersion:1,contract:'topomare.rockdev.navigation-dataset.v1',
    datasetId:'valhalla-'+digest.slice(0,32),engineVersion:input.engineVersion,graphBuilderVersion:input.graphBuilderVersion,
    graphBuilderImageDigest:input.graphBuilderImageDigest,runtimeSha256:sha(await bounded(input.runtimePath,32*1024**2)),
    osmTimestamp:input.osmTimestamp,coverage:input.coverage,graphBounds:input.graphBounds,
    baseUrl:input.publicMapOrigin+'/navigation/'+digest,bundle:{url:input.publicMapOrigin+'/maps/'+fileName,sha256:digest,byteSize},assets});
  await rename(path,join(input.outputRoot,fileName));
  const receipt={schemaVersion:1,contract:'topomare.rockdev.navigation-build.v1',dataset,osmSha256:input.osmSha256,
    nativeConfigSha256:sha(await bounded(input.configPath,1024**2)),implementationSha256:sha(await bounded(fileURLToPath(import.meta.url),1024**2)),
    selection:'COMPLETE_GRAPH_ALL_HIERARCHY_LEVELS'};
  for(const [name,value] of [['navigation-dataset.json',dataset],['navigation-receipt.json',receipt]] as const){
    const output=await open(join(input.outputRoot,name),'wx',0o600);try{await output.writeFile(canonicalJson(value)+'\n');await output.sync();}finally{await output.close();}
  }
  return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==3)throw Error('usage: build-navigation-bundle.ts /absolute/build-input.json');
  const result=await buildNavigationBundle(JSON.parse((await bounded(resolve(process.argv[2]!),1024**2)).toString('utf8')));
  console.log(JSON.stringify({datasetId:result.dataset.datasetId,bundle:result.dataset.bundle,files:result.dataset.assets.length}));
}
