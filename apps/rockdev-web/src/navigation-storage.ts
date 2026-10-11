import {NavigationDatasetSchema,canonicalJson,type NavigationDataset} from '@topomare/rockdev-contracts';
const ROOT='rockdev-navigation-v1';
export interface InstalledNavigationDataset {id:string;dataset:NavigationDataset}
const fileName=(path:string)=>path.replaceAll('/','_');
const root=()=>navigator.storage.getDirectory().then(root=>root.getDirectoryHandle(ROOT,{create:true}));
export const sha256=async(bytes:BufferSource)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
export async function installedNavigationDatasets():Promise<InstalledNavigationDataset[]>{
  const directory=await root(),result:InstalledNavigationDataset[]=[];
  for await(const [id,handle] of (directory as FileSystemDirectoryHandle&{entries():AsyncIterableIterator<[string,FileSystemHandle]>}).entries()){
    if(handle.kind!=='directory'||!/^[-a-f0-9]{36}$/u.test(id))continue;
    try{const file=await (await (handle as FileSystemDirectoryHandle).getFileHandle('ready.json')).getFile();
      if(file.size>2*1024**2)continue;const dataset=NavigationDatasetSchema.parse(JSON.parse(await file.text()));result.push({id,dataset});}catch{/* A partial download is not ready. */}
    if(result.length>128)throw Error('Too many navigation areas are installed');
  }
  return result;
}
export async function readNavigationAsset(id:string,path:string):Promise<File>{
  if(!/^[-a-f0-9]{36}$/u.test(id))throw Error('Invalid navigation area');
  const directory=await (await root()).getDirectoryHandle(id);
  const manifest=await (await directory.getFileHandle('ready.json')).getFile();
  if(manifest.size>2*1024**2)throw Error('Navigation manifest exceeds its bound');
  const dataset=NavigationDatasetSchema.parse(JSON.parse(await manifest.text())),asset=dataset.assets.find(asset=>asset.path===path);
  if(!asset)throw Error('This route needs graph coverage outside the downloaded area');
  const file=await (await directory.getFileHandle(fileName(path))).getFile();
  if(file.size!==asset.byteSize||await sha256(await file.arrayBuffer())!==asset.sha256)throw Error('Navigation data is missing or damaged; download this area again');
  return file;
}
export async function installNavigationDataset(input:NavigationDataset,signal:AbortSignal,onProgress:((done:number,total:number)=>void)|undefined,bundle:Blob){
  return navigator.locks.request(ROOT,{signal},()=>install(input,signal,onProgress,bundle));
}
async function install(input:NavigationDataset,signal:AbortSignal,onProgress:((done:number,total:number)=>void)|undefined,bundle:Blob){
  const dataset=NavigationDatasetSchema.parse(input),total=dataset.assets.reduce((n,asset)=>n+asset.byteSize,0);
  if(bundle.size!==dataset.bundle.byteSize)throw Error('Navigation bundle size differs from its manifest');
  const existing=(await installedNavigationDatasets()).find(item=>canonicalJson(item.dataset)===canonicalJson(dataset));
  if(existing){
    try{for(const asset of dataset.assets){signal.throwIfAborted();await readNavigationAsset(existing.id,asset.path);}return existing;}
    catch(error){signal.throwIfAborted();}
  }
  // A repair must preserve saved-pack references. Deterministic IDs also make
  // simultaneous downloads and retries after an interrupted repair converge.
  const digest=await sha256(new TextEncoder().encode(canonicalJson(dataset)));
  const id=existing?.id??[digest.slice(0,8),digest.slice(8,12),digest.slice(12,16),digest.slice(16,20),digest.slice(20,32)].join('-');
  const parent=await root();
  await parent.removeEntry(id,{recursive:true}).catch(error=>{if(error instanceof DOMException&&error.name==='NotFoundError')return;throw error;});
  const estimate=await navigator.storage.estimate();
  if(estimate.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<total*1.1)throw Error('There is not enough browser storage for navigation');
  const directory=await parent.getDirectoryHandle(id,{create:true});let completed=0;
  try{
    for(const asset of dataset.assets){
      signal.throwIfAborted();const response=new Response(bundle.slice(completed,completed+asset.byteSize));
      if(!response.ok||!response.body)throw Error('Navigation download failed');
      const reader=response.body.getReader(),bytes=new Uint8Array(asset.byteSize);let offset=0;
      try{for(;;){const next=await reader.read();if(next.done)break;if(offset+next.value.byteLength>bytes.length)throw Error('Navigation asset exceeded its bound');bytes.set(next.value,offset);offset+=next.value.byteLength;}}
      catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
      if(offset!==bytes.length||await sha256(bytes)!==asset.sha256)throw Error('Navigation asset failed integrity verification');
      const writer=await (await directory.getFileHandle(fileName(asset.path),{create:true})).createWritable();
      try{await writer.write(bytes);await writer.close();}catch(error){await writer.abort();throw error;}
      completed+=asset.byteSize;onProgress?.(completed,total);
    }
    signal.throwIfAborted();const writer=await (await directory.getFileHandle('ready.json',{create:true})).createWritable();
    try{await writer.write(canonicalJson(dataset));await writer.close();}catch(error){await writer.abort();throw error;}
    return {id,dataset};
  }catch(error){await parent.removeEntry(id,{recursive:true}).catch(()=>undefined);throw error;}
}
export async function removeNavigationDataset(id:string){
  await navigator.locks.request(ROOT,async()=>{
    if(!/^[-a-f0-9]{36}$/u.test(id))throw Error('Invalid navigation area');
    const directory=await root();await directory.removeEntry(id,{recursive:true});
  });
}
export function navigationCovers(dataset:NavigationDataset,coordinate:readonly[number,number]){
  const b=dataset.coverage;return coordinate[0]>=b.west&&coordinate[0]<=b.east&&coordinate[1]>=b.south&&coordinate[1]<=b.north;
}
