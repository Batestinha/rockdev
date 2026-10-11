/** Reproduce the qualified native runtime from the same graph used offline. */
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalJson} from '@topomare/rockdev-contracts';
import {NavigationBuildReceiptSchema} from './prepare-outdoor-deployment.js';
const sha=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
const BASE='sha256:18cb42988e03c70dc4bc4ca095a259ec4db5e5df928be65956fc1c64c280b47a';
export function nativeNavigationConfig(input:Record<string,any>){
  const config=structuredClone(input);
  for(const key of ['mjolnir','loki','thor','logging','service_limits','httpd'])
    if(!config[key]||typeof config[key]!=='object'||Array.isArray(config[key]))throw Error('Incomplete native routing configuration');
  config.additional_data={};config.logging.color=false;config.loki.actions=['route','status'];
  Object.assign(config.mjolnir,{tile_dir:'/graph/tiles',concurrency:1,max_cache_size:128*1024**2,
    use_lru_mem_cache:true,lru_mem_cache_hard_control:true});
  for(const key of ['admin','timezone','tile_url','tile_extract','traffic_extract','landmarks','transit_dir','transit_feeds_dir'])delete config.mjolnir[key];
  for(const mode of ['auto','bicycle','pedestrian'])config.service_limits[mode].max_locations=2;
  config.thor.clear_reserved_memory=true;
  for(const key of ['max_reserved_labels_count_astar','max_reserved_labels_count_bidir_astar','max_reserved_labels_count_bidir_dijkstras','max_reserved_labels_count_dijkstras'])config.thor[key]=100000;
  if(config.httpd.service?.listen!=='tcp://*:8002')throw Error('Native router must use its private port');
  return config;
}
async function bounded(file:string,maximum:number){const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const info=await handle.stat();if(!info.isFile()||info.size<1||info.size>maximum)throw Error('Unbounded native routing input');return await handle.readFile();}finally{await handle.close();}}
export async function prepareNavigationImage(receiptInput:unknown,nativeBytes:Buffer,bundlePath:string,output:string){
  const receipt=NavigationBuildReceiptSchema.parse(receiptInput),dataset=receipt.dataset;
  if(dataset.graphBuilderImageDigest!==BASE||dataset.graphBuilderVersion!=='3.9.1'||dataset.engineVersion!=='4.0.0')throw Error('Native graph engine requires new qualification');
  if(nativeBytes.length>1024**2||sha(nativeBytes)!==receipt.nativeConfigSha256)throw Error('Native configuration differs from graph receipt');
  for(const path of [bundlePath,output])if(resolve(path)!==path||path==='/')throw Error('Absolute normalized routing paths are required');
  const config=canonicalJson(nativeNavigationConfig(JSON.parse(nativeBytes.toString('utf8'))));
  const file=await open(bundlePath,constants.O_RDONLY|constants.O_NOFOLLOW);
  let ownedOutput=false;
  try{
    const before=await file.stat();if(!before.isFile()||before.size!==dataset.bundle.byteSize)throw Error('Navigation bundle size differs');
    await mkdir(output,{mode:0o700});ownedOutput=true;let offset=0;const hash=createHash('sha256');
    for(const asset of dataset.assets){
      const bytes=Buffer.alloc(asset.byteSize);let read=0;
      while(read<bytes.length){const result=await file.read(bytes,read,bytes.length-read,offset+read);if(!result.bytesRead)throw Error('Truncated navigation bundle');read+=result.bytesRead;}
      offset+=bytes.length;hash.update(bytes);if(sha(bytes)!==asset.sha256)throw Error('Navigation asset digest differs: '+asset.path);
      if(asset.path.endsWith('.gph')){const target=join(output,'tiles',asset.path);await mkdir(dirname(target),{recursive:true,mode:0o755});await writeFile(target,bytes,{flag:'wx',mode:0o644});}
    }
    const after=await file.stat();
    if(hash.digest('hex')!==dataset.bundle.sha256||offset!==dataset.bundle.byteSize||before.mtimeMs!==after.mtimeMs||before.size!==after.size)throw Error('Navigation bundle differs from immutable receipt');
    const result={navigationBuild:receipt,runtimeConfigSha256:sha(config)};
    await writeFile(join(output,'config.json'),config,{flag:'wx',mode:0o644});
    await writeFile(join(output,'graph-receipt.json'),canonicalJson(result)+'\n',{flag:'wx',mode:0o644});return result;
  }catch(error){if(ownedOutput)await rm(output,{recursive:true});throw error;}
  finally{await file.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [receipt,native,bundle,output]=process.argv.slice(2);if(!receipt||!native||!bundle||!output||process.argv.length!==6)throw Error('usage: prepare-navigation-image.ts /receipt.json /native-config.json /bundle.nav /new-context');
  const result=await prepareNavigationImage(JSON.parse((await bounded(receipt,2*1024**2)).toString()),await bounded(native,1024**2),bundle,output);
  console.log(JSON.stringify({datasetId:result.navigationBuild.dataset.datasetId,runtimeConfigSha256:result.runtimeConfigSha256,output}));
}
