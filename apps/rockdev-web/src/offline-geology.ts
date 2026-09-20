import {GeologyContextResponseSchema,LocalCartaResponseSchema,MapLayerInspectionSchema,geologyContains,offlineGeologyContext,
  type OfflineGeologyRegion,type GeologyContextUnit} from '@topomare/rockdev-contracts';
let frozen:OfflineGeologyRegion|undefined;
let assets=new Map<string,string>();
export function mountOfflineGeology(region:OfflineGeologyRegion|undefined,next:Map<string,string>){
  for(const url of assets.values())URL.revokeObjectURL(url);
  frozen=region;assets=next;
}
export function offlineCartaArtifact(sha256:string){return assets.get(sha256);}
export function offlineGeologyOutline(unit:GeologyContextUnit){
  const item=frozen?.units.find(r=>r.unit.unitId===unit.unitId&&r.unit.sourceId===unit.sourceId&&r.unit.sourceSha256===unit.sourceSha256);
  if(!item)throw Error('This unit outline is not included in the open map bundle');
  return {geometry:item.geometry,name:item.unit.name};
}
export function offlineCarta(code:string){
  const sheet=frozen?.sheets.find(s=>s.code===code);
  if(!sheet||!frozen?.releaseId||!frozen.manifestSha256)throw Error('This sheet was not included in the open map bundle');
  return LocalCartaResponseSchema.parse({schemaVersion:1,revision:frozen.revision,releaseId:frozen.releaseId,manifestSha256:frozen.manifestSha256,sheet});
}
export function readOfflineGeology(coordinates:[number,number][]){
  if(!frozen)throw Error('This bundle has no frozen geology context. Download a version 6 bundle while connected.');
  return GeologyContextResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',geologyRevision:frozen.revision,
    samples:coordinates.map(coordinate=>offlineGeologyContext(frozen!,coordinate))});
}
export function inspectOfflineCartas(coordinates:[number,number][]){
  if(!frozen)throw Error('This bundle has no retained carta context');
  return MapLayerInspectionSchema.parse({layerId:'lneg-geological-sheets',revision:frozen.revision,samples:coordinates.map(coordinate=>{
    const sheets=frozen!.sheets.filter(s=>{const geometry=s.footprint??s.indexFootprint;return geometry&&geologyContains(coordinate,geometry);})
      .map(s=>({code:s.code,title:s.title,year:s.year,edition:s.edition,published:s.status!=='UNPUBLISHED',hasExplanatoryNotes:s.originals.some(o=>o.kind==='NOTES'),url:s.sourcePage}));
    return {coordinate,status:sheets.length?'COMPLETE':'UNAVAILABLE',value:null,sheets,
      note:'Retained local carta release. Documents and interpretations are frozen in this map bundle.'};
  })});
}
