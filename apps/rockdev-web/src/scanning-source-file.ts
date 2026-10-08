import {z} from 'zod';
import {ScanningSourceImportFeatureSchema} from '@topomare/rockdev-contracts';

const documentSchema=z.object({type:z.literal('FeatureCollection'),features:z.array(z.object({
  type:z.literal('Feature'),id:z.union([z.string(),z.number().int().safe()]).optional(),
  geometry:z.unknown(),properties:z.record(z.unknown()).nullable(),
})),numberMatched:z.number().int().nonnegative().optional(),numberReturned:z.number().int().nonnegative().optional(),
exceededTransferLimit:z.boolean().optional(),links:z.array(z.object({rel:z.string(),href:z.string()})).optional()});

export async function readScanningSourceFile(file:File,config:Record<string,unknown>){
  if(file.size>32*1024**2)throw Error('Source files must be at most 32 MiB. Use a paginated service for larger datasets.');
  const text=await file.text(),document=documentSchema.parse(JSON.parse(text));
  if(document.exceededTransferLimit||document.links?.some(link=>link.rel==='next')
    ||document.numberMatched!==undefined&&document.numberMatched!==document.features.length
    ||document.numberReturned!==undefined&&document.numberReturned!==document.features.length)
    throw Error('The file contains an incomplete source snapshot.');
  const features=document.features.map(feature=>{
    const properties=feature.properties??{},id=typeof config.idProperty==='string'?properties[config.idProperty]:feature.id??properties.id;
    if(typeof id!=='string'&&!(typeof id==='number'&&Number.isSafeInteger(id)))
      throw Error('Every source feature needs a stable identifier. Configure its ID field.');
    const name=typeof config.nameProperty==='string'?properties[config.nameProperty]:properties.name??properties.nome??id;
    if(typeof name!=='string'&&typeof name!=='number')throw Error('The configured name field must contain text.');
    return ScanningSourceImportFeatureSchema.parse({id:String(id),name:String(name),geometry:feature.geometry,properties});
  });
  if(new Set(features.map(feature=>feature.id)).size!==features.length)throw Error('Feature IDs must be unique within a snapshot.');
  const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
  return {features,sha256,sourceVersion:file.name,acquiredAt:new Date().toISOString(),
    acquisition:{kind:'FILE' as const,name:file.name,byteSize:file.size,sha256}};
}
