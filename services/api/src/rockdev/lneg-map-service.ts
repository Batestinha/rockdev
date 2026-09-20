import sharp from 'sharp';
import {readFile} from 'node:fs/promises';
import {MapLayerDescriptorSchema,MapLayerInspectionSchema,type CartaSheet} from '@topomare/rockdev-contracts';
import {PublishedRasterReader,publishedTileBounds} from '@topomare/rockdev-map-delivery';
import type {DatabasePool} from '../database.js';
import {LocalCartaService} from './lneg-carta-service.js';
import {discoveryFail} from './discovery-support.js';

export const LNEG_LAYER_ID='lneg-geological-sheets';
const portal='https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/';
export function lnegLayer(revision:string,ready=false,footprint:unknown=null) {
  return MapLayerDescriptorSchema.parse({id:LNEG_LAYER_ID,title:'LNEG · Cartas geológicas 1:50 000',kind:'GEOLOGY',
    modality:null,revision,availability:ready?'READY':'UNAVAILABLE',minimumZoom:8,maximumZoom:15,
    tiles:`/api/v4/rockdev/map-layer-tiles/${LNEG_LAYER_ID}/${revision}/{z}/{x}/{y}.png`,
    legend:[],sources:[],cells:[],sourcesTruncated:false,footprint,offlineAllowed:true,delivery:'IMMUTABLE',
    provider:{title:'LNEG — Carta Geológica de Portugal',attribution:'LNEG — Laboratório Nacional de Energia e Geologia, I.P.',
      url:portal,scale:50000,note:'Retained local carta release. Printed legends are specific to each sheet. Provisional extraction and uncertain contacts are identified separately; unreferenced documents supply no spatial interpretation.'}});
}

/** All reads are local and pinned to the geology release, independently of scan publication. */
export class LnegMapService {
  readonly local:LocalCartaService;
  private readonly reader:PublishedRasterReader;
  private readonly cache=new Map<string,Buffer>();
  constructor(private readonly pool:Pick<DatabasePool,'query'>){
    this.local=new LocalCartaService(pool);this.reader=new PublishedRasterReader(a=>this.local.store.path(a));
  }
  async layer(){
    const current=await this.local.current();if(!current)return lnegLayer('0');
    const row=(await this.pool.query(`SELECT count(*) FILTER(WHERE tiles IS NOT NULL)::int ready,
      ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_UnaryUnion(ST_Collect(geometry)),0.0005))::jsonb footprint
      FROM rockdev.lneg_carta_sheets WHERE release_id=$1`,[current.id])).rows[0]!;
    return lnegLayer(current.revision,row.ready>0,row.footprint);
  }
  async legend(){
    const current=await this.local.current(),items:{label:string;image:string}[]=[];
    if(current)for(const sheet of await this.local.sheets(current.revision)){
      for(const entry of sheet.legend){
        if(!entry.swatch&&!entry.colour)continue;
        const bytes=entry.swatch&&entry.swatch.byteSize<=12000?await readFile(await this.local.store.path(entry.swatch)):
          entry.colour?await sharp({create:{width:24,height:16,channels:4,background:entry.colour}}).png().toBuffer():undefined;
        if(bytes)items.push({label:`${sheet.code} · ${entry.symbolId} · ${entry.originalPt}`.slice(0,500),image:`data:image/png;base64,${bytes.toString('base64')}`});
        if(items.length>=100)break;
      }if(items.length>=100)break;
    }
    return {source:'Locally retained LNEG cartas',scale:50000,items,
      note:current?'Symbols are read from each retained sheet. Open a sheet for its complete Portuguese legend, separate translations and extraction status.':'The local carta collection has not yet been activated.'};
  }
  async tile(revision:string,z:number,x:number,y:number){
    if(!Number.isInteger(z)||z<8||z>15||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)
      discoveryFail('lneg_tile_coordinates','Geological tiles require zoom 8–15 and valid coordinates');
    const key=`${revision}/${z}/${x}/${y}`,cached=this.cache.get(key);if(cached)return cached;
    const bounds=publishedTileBounds(z,x,y),rows=(await this.pool.query<{tiles:NonNullable<CartaSheet['tiles']>}>(`
      SELECT s.tiles FROM rockdev.lneg_carta_sheets s JOIN rockdev.lneg_carta_releases r ON r.id=s.release_id
      WHERE r.revision=$1 AND s.tiles IS NOT NULL AND s.geometry && ST_MakeEnvelope($2,$3,$4,$5,4326)
      ORDER BY (s.metadata->>'status'='VERIFIED') DESC,s.alignment_error_metres,s.code LIMIT 17`,[revision,...bounds])).rows;
    if(rows.length>16)discoveryFail('lneg_tile_budget','Carta tile exceeds its source budget');
    const result=Buffer.alloc(256*256*4);
    for(const {tiles} of rows){if(z<tiles.minimumZoom||z>tiles.maximumZoom)continue;
      const pixels=await this.reader.artifactPixels(tiles.artifact,z,x,y);if(!pixels)continue;
      for(let i=0;i<pixels.length;i+=4)if(result[i+3]===0&&pixels[i+3]!>0)pixels.copy(result,i,i,i+4);
    }
    const png=await sharp(result,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
    this.cache.set(key,png);while(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);return png;
  }
  async inspect(revision:string,coordinates:[number,number][]){
    if(coordinates.length!==1)discoveryFail('lneg_point_budget','Inspect one geological location at a time');
    const coordinate=coordinates[0]!,rows=(await this.pool.query<{code:string;metadata:CartaSheet;originals:CartaSheet['originals']}>(`
      SELECT s.code,s.metadata,s.originals FROM rockdev.lneg_carta_sheets s JOIN rockdev.lneg_carta_releases r ON r.id=s.release_id
      WHERE r.revision=$1 AND ST_Covers(coalesce(s.geometry,s.index_geometry),ST_SetSRID(ST_MakePoint($2,$3),4326)) ORDER BY s.code LIMIT 8`,[revision,...coordinate])).rows;
    const sheets=rows.map(s=>({code:s.code,title:s.metadata.title,year:s.metadata.year,edition:s.metadata.edition,
      published:s.metadata.status!=='UNPUBLISHED',hasExplanatoryNotes:s.originals.some(o=>o.kind==='NOTES'),url:s.metadata.sourcePage}));
    return MapLayerInspectionSchema.parse({layerId:LNEG_LAYER_ID,revision,samples:[{coordinate,status:sheets.length?'COMPLETE':'UNAVAILABLE',
      value:null,sheets,note:'Local immutable carta release. Open the retained sheet and its legend; extracted geology remains provisional until independently verified.'}]});
  }
}
