/** Operator-only, bounded display derivation. Run host builds through topomare-guarded-build. */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {open,readFile,stat,rename} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {z} from 'zod';
import {canonicalJson,classifyOutdoorFeature,classifyOsmLabels,OSM_LABEL_SCHEMA,OSM_LABEL_REFERENCE,OSM_LABEL_POLICY_VERSION,osmCanonicalLabelIdentity,IsoDateTimeSchema,Sha256Schema} from '@topomare/rockdev-contracts';
import {outdoorLabelPoint} from './lib/outdoor-label-point.js';

const Receipt=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.outdoor-extraction.v1'),
  sourceSha256:Sha256Schema,sourceByteSize:z.number().int().positive().max(1024**3),snapshotAt:IsoDateTimeSchema,
  featureSha256:Sha256Schema,featureByteSize:z.number().int().positive().max(12*1024**3),implementationSha256:Sha256Schema,
  sourceUrl:z.string().url(),license:z.literal('ODbL-1.0'),attribution:z.string(),counts:z.record(z.number().int().nonnegative())}).strict();
const coordinate=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
// Large protected-area outlines can exceed 65k vertices while remaining below
// the extraction's 2 MiB feature bound. Dispatch by type before validating them.
const geometry=z.discriminatedUnion('type',[z.object({type:z.literal('Point'),coordinates:coordinate}),
  z.object({type:z.literal('LineString'),coordinates:z.array(coordinate).min(2).max(262144)}),
  z.object({type:z.literal('MultiLineString'),coordinates:z.array(z.array(coordinate).min(2).max(262144)).max(8192)}),
  z.object({type:z.literal('Polygon'),coordinates:z.array(z.array(coordinate).min(4).max(262144)).max(8192)}),
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(z.array(coordinate).min(4).max(262144)).max(8192)).max(8192)})]);
const Feature=z.object({type:z.literal('Feature'),id:z.string().max(128),properties:z.record(z.string().max(256),z.union([z.string().max(65536),z.number(),z.boolean()])),geometry}).strict();
async function digest(path:string,maximum:number){const hash=createHash('sha256');let byteSize=0;
  const handle=await open(path,'r');try{const info=await handle.stat();if(!info.isFile()||info.size>maximum)throw Error('Unbounded input');
    for await(const bytes of handle.createReadStream({autoClose:false})){byteSize+=bytes.length;hash.update(bytes);}}
  finally{await handle.close();}return {sha256:hash.digest('hex'),byteSize};}
async function* outdoorFeatures(input:string,boundariesOnly=false){
  let pending='',bytes=0;
  const parse=(line:string)=>{
    const value:unknown=JSON.parse(line);
    // The anchor pass needs only boundaries. Every feature is still fully
    // validated in the subsequent emission pass, without parsing the large
    // geometry arrays of unrelated buildings and roads twice.
    if(boundariesOnly&&!(value as {properties?:{boundary?:unknown}}|null)?.properties?.boundary)return undefined;
    return Feature.parse(value);
  };
  for await(const chunk of createReadStream(input,{encoding:'utf8',highWaterMark:64*1024})){
    bytes+=Buffer.byteLength(chunk);if(bytes>12*1024**3)throw Error('Outdoor input exceeds bound');
    pending+=chunk;let end:number;
    while((end=pending.indexOf('\n'))>=0){if(end>2*1024**2)throw Error('Oversized outdoor feature');
      const line=pending.slice(0,end);pending=pending.slice(end+1);if(line.trim()){const feature=parse(line);if(feature)yield feature;}}
    if(pending.length>2*1024**2)throw Error('Oversized outdoor feature');
  }
  if(pending.trim()){const feature=parse(pending);if(feature)yield feature;}
}
function labelAnchor(g:z.infer<typeof geometry>):[number,number]|undefined{
  if(g.type==='Point')return g.coordinates;
  if(g.type==='Polygon')return outdoorLabelPoint([g.coordinates]);
  if(g.type==='MultiPolygon')return outdoorLabelPoint(g.coordinates);
  const lines=g.type==='LineString'?[g.coordinates]:g.coordinates;
  const longest=lines.reduce((best,line)=>line.length>best.length?line:best,lines[0]??[]);
  return longest[Math.floor(longest.length/2)];
}
export async function classifyOutdoorSequence(input:string,output:string,maximum=12*1024**3){
  // Choose one whole-feature anchor before tile clipping. Prefer complete area
  // geometry, preserving holes; retained line-only extracts use stable member
  // identity. Store only bounded anchors, never all national geometry.
  const boundaries=new Map<string,{id:string;rank:number;point:[number,number]}>();
  for await(const feature of outdoorFeatures(input,true)){
    if(!feature.properties.boundary||feature.properties['@label_suppressed'])continue;
    if(!classifyOsmLabels(feature.properties,feature.id).some(label=>label.label_group==='names'&&label.label_class!=='address'))continue;
    const identity=osmCanonicalLabelIdentity(feature.properties,feature.id),point=labelAnchor(feature.geometry);
    if(!point)continue;
    const rank=['Polygon','MultiPolygon'].includes(feature.geometry.type)?0:feature.geometry.type==='Point'?1:2;
    const previous=boundaries.get(identity);
    if(!previous||rank<previous.rank||rank===previous.rank&&feature.id<previous.id)boundaries.set(identity,{id:feature.id,rank,point});
    if(boundaries.size>20000)throw Error('Canonical boundary labels exceed their bound');
  }
  const writer=await open(output,'wx',0o600);let total=0,features=0,buffered=0;
  let buffer:Buffer[]=[];const counts:Record<string,number>={};
  const flush=async()=>{if(buffered){await writer.write(Buffer.concat(buffer,buffered));buffer=[];buffered=0;}};
  const emit=async(feature:z.infer<typeof Feature>)=>{
    const classified=(feature.properties['@label_only']?[]:classifyOutdoorFeature(feature.properties,feature.geometry.type)).map(item=>({item,geometry:feature.geometry}));
    if(feature.geometry.type==='Polygon'||feature.geometry.type==='MultiPolygon'){
      const polygons=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates;
      if(feature.properties.boundary)for(const item of classifyOutdoorFeature(feature.properties,'MultiLineString').filter(item=>item.layer==='boundaries'))
        classified.push({item,geometry:{type:'MultiLineString',coordinates:polygons.flat()}});
      const p=feature.properties;
      if(p.amenity||p.tourism||p.shop||p.historic||p.leisure==='nature_reserve'||
        ['beach','bare_rock','rock','stone','peak','cave_entrance','viewpoint','waterfall','spring','saddle','cliff','nature_reserve','tree','ridge'].includes(String(p.natural))){
        const point=outdoorLabelPoint(polygons);
        if(point)for(const item of classifyOutdoorFeature({...p,...(p.leisure==='nature_reserve'?{natural:'nature_reserve'}:{})},'Point').filter(item=>item.layer==='pois'))
          classified.push({item,geometry:{type:'Point',coordinates:point}});
      }
    }
    const p=feature.properties,polygon=feature.geometry.type==='Polygon'||feature.geometry.type==='MultiPolygon';
    const polygons=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.type==='MultiPolygon'?feature.geometry.coordinates:undefined;
    const anchor=polygons?outdoorLabelPoint(polygons):undefined;
    for(const label of classifyOsmLabels(p,feature.id.replace(/:(area|line|point)$/u,''))){
      const canonical=p.boundary&&label.label_group==='names'&&label.label_class!=='address'?boundaries.get(String(label.source_id)):undefined;
      if(p.boundary&&label.label_group==='names'&&label.label_class!=='address'&&canonical?.id!==feature.id)continue;
      const geometry=canonical?{type:'Point' as const,coordinates:canonical.point}:
        polygon?anchor?{type:'Point' as const,coordinates:anchor}:undefined:feature.geometry;
      if(!geometry)continue;
      // Geographic anchors are calculated from whole geometry, before the tile
      // encoder clips lines. 3D renderers never use a moving tile midpoint.
      const lines=geometry.type==='LineString'?[geometry.coordinates]:geometry.type==='MultiLineString'?geometry.coordinates:undefined;
      const longest=lines?.reduce((best,line)=>line.length>best.length?line:best,lines[0]??[]);
      const centre=anchor??(geometry.type==='Point'?geometry.coordinates:longest?.[Math.floor(longest.length/2)]);
      if(centre){label.anchor_lng=centre[0];label.anchor_lat=centre[1];}
      const layer=geometry.type==='Point'?'label_points':'label_lines';
      classified.push({item:{layer,minimumZoom:Math.min(16,label.display_min_zoom),properties:label} as typeof classified[number]['item'],geometry});
    }
    for(const {item,geometry} of classified){
      const bytes=Buffer.from(JSON.stringify({...feature,geometry,properties:item.properties,
        tippecanoe:{layer:item.layer,minzoom:item.minimumZoom}})+'\n');
      total+=bytes.length;if(total>maximum)throw Error('Outdoor display exceeds output bound');
      buffer.push(bytes);buffered+=bytes.length;if(buffered>=1024**2)await flush();
      features++;counts[item.layer]=(counts[item.layer]??0)+1;
    }};
  try{for await(const feature of outdoorFeatures(input))await emit(feature);await flush();await writer.sync();}finally{await writer.close();}
  return {features,counts,byteSize:total};
}
async function main(){
  const [input,receiptPath,outputRoot,tippecanoe]=process.argv.slice(2);
  if(!input||!receiptPath||!outputRoot||!tippecanoe||[input,receiptPath,outputRoot,tippecanoe].some(p=>resolve(p)!==p)||outputRoot==='/')
    throw Error('usage: build-outdoor-display.ts /absolute/features.geojsonseq /absolute/receipt.json /absolute/task-output /absolute/tippecanoe');
  if((await stat(receiptPath)).size>65536)throw Error('Extraction receipt exceeds bound');
  const receipt=Receipt.parse(JSON.parse(await readFile(receiptPath,'utf8'))),binding=await digest(input,12*1024**3);
  if(binding.sha256!==receipt.featureSha256||binding.byteSize!==receipt.featureByteSize)throw Error('Extraction bytes differ from receipt');
  const sequence=join(outputRoot,'outdoor-display.geojsonseq'),archive=join(outputRoot,'outdoor.pmtiles');
  const classification=await classifyOutdoorSequence(input,sequence);
  await new Promise<void>((accept,reject)=>{const child=spawn(tippecanoe,['--output',archive,'--minimum-zoom=0','--maximum-zoom=16',
    '--name='+OSM_LABEL_SCHEMA,'--description='+JSON.stringify({labelSchema:OSM_LABEL_SCHEMA,labelReference:OSM_LABEL_REFERENCE,labelPolicyVersion:OSM_LABEL_POLICY_VERSION}),'--no-feature-limit','--no-tile-size-limit','--no-tiny-polygon-reduction','--buffer=8','--attribution=© OpenStreetMap contributors',sequence],{stdio:'inherit'});
    child.on('error',reject);child.on('exit',code=>code===0?accept():reject(Error('Outdoor tiling failed: '+code)));});
  const archiveBinding=await digest(archive,4*1024**3),fileName='outdoor-'+archiveBinding.sha256+'.pmtiles';
  await rename(archive,join(outputRoot,fileName));
  const result={schemaVersion:1,contract:'topomare.rockdev.outdoor-display-build.v1',source:receipt,
    classification,archive:{fileName,...archiveBinding},minimumZoom:0,maximumZoom:16,featureDropping:false,
    implementationSha256:(await digest(fileURLToPath(import.meta.url),1024**2)).sha256,
    classifierSha256:(await digest(fileURLToPath(new URL('../packages/contracts/src/outdoor-features.ts',import.meta.url)),1024**2)).sha256,
    labelSchema:OSM_LABEL_SCHEMA,labelReference:OSM_LABEL_REFERENCE,labelPolicyVersion:OSM_LABEL_POLICY_VERSION,labelPolicySha256:(await digest(fileURLToPath(new URL('../packages/contracts/src/osm-label-policy.ts',import.meta.url)),1024**2)).sha256,
    labelPointSha256:(await digest(fileURLToPath(new URL('./lib/outdoor-label-point.ts',import.meta.url)),1024**2)).sha256,
    tippecanoe:{version:'2.79.0',sourceCommit:'68ab8dcc229f95b8b25877697d5e8d66783af503',binarySha256:(await digest(tippecanoe,256*1024**2)).sha256}};
  const writer=await open(join(outputRoot,'outdoor-receipt.json'),'wx',0o600);
  try{await writer.writeFile(canonicalJson(result)+'\n');await writer.sync();}finally{await writer.close();}
  process.stdout.write(canonicalJson(result)+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
