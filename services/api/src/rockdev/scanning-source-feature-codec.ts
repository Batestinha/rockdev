import type {Hash} from 'node:crypto';
import {z} from 'zod';
import {canonicalJson,ScanningSourceImportFeatureSchema} from '@topomare/rockdev-contracts';

type Feature=z.infer<typeof ScanningSourceImportFeatureSchema>;
function position(value:unknown):value is [number,number]{
  return Array.isArray(value)&&value.length===2&&typeof value[0]==='number'&&typeof value[1]==='number'
    &&Number.isFinite(value[0])&&Number.isFinite(value[1])&&Math.abs(value[0])<=180&&Math.abs(value[1])<=90;
}
function polygon(value:unknown){
  return Array.isArray(value)&&value.length>0&&value.every(ring=>{
    if(!Array.isArray(ring)||ring.length<4||ring.length>2_000_000||!ring.every(position))return false;
    return ring[0]![0]===ring.at(-1)![0]&&ring[0]![1]===ring.at(-1)![1];
  });
}
// The public contract's array/tuple parsers deep-copy every coordinate. Import
// pages can contain hundreds of thousands of positions; validate the identical
// geometry rules without allocating another geometry tree in the API process.
const geometry=z.custom<Feature['geometry']>((value:unknown)=>{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>key!=='type'&&key!=='coordinates'))return false;
  const object=value as Record<string,unknown>;
  return object.type==='Point'?position(object.coordinates):object.type==='Polygon'?polygon(object.coordinates):
    object.type==='MultiPolygon'&&Array.isArray(object.coordinates)&&object.coordinates.length>0&&object.coordinates.every(polygon);
},'Invalid source geometry');
const feature=ScanningSourceImportFeatureSchema.extend({geometry});
export function parseScanningSourceFeature(value:unknown):Feature{return feature.parse(value);}

/** Exactly canonicalJson(feature) + newline, streamed into the digest. Avoid
 * materializing a string for every position and every enclosing coordinate array. */
export function hashScanningSourceFeature(hash:Pick<Hash,'update'>,value:Feature){
  let buffer='';
  const write=(text:string)=>{buffer+=text;if(buffer.length>=16_384){hash.update(buffer);buffer='';}};
  const coordinates=(part:unknown)=>{
    const array=part as unknown[];
    if(typeof array[0]==='number'){write(canonicalJson(array));return;}
    write('[');for(let index=0;index<array.length;index++){if(index)write(',');coordinates(array[index]);}write(']');
  };
  write('{"geometry":{"coordinates":');coordinates(value.geometry.coordinates);
  write(',"type":'+canonicalJson(value.geometry.type)+'},"id":'+canonicalJson(value.id)+',"name":'+canonicalJson(value.name)+
    ',"properties":'+canonicalJson(value.properties)+'}\n');
  if(buffer)hash.update(buffer);
}
