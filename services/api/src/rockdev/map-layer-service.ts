import {PublishedRasterReader,publishedMapRowsSql,publishedImageryRowsSql,publishedImageryCandidates,type PublishedMapRow} from "@topomare/rockdev-map-delivery";
import { z } from "zod";
import { MapLayerCatalogSchema, MapLayerQuerySchema, MapLayerInspectionSchema,
  FrozenPackImagerySchema,ORTHOPHOTO_SELECTION_POLICY,type MapPublicationReceipt } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { DiscoveryArtifactStore } from "./discovery-artifact-store.js";
import { discoveryFail } from "./discovery-support.js";
import {LnegLocationService} from './lneg-location-service.js';
import {PublishedGeologyService} from './published-geology-service.js';

const definitions = [
  {id:"discovery-imagery",title:"Discovery source imagery",kind:"IMAGERY",modality:"VISUAL"},
  {id:"imagery-source-coverage",title:"Usable imagery inputs",kind:"COVERAGE",modality:"VISUAL"},
] as const;
type Row=PublishedMapRow;
const revisionSchema=z.string().regex(/^[0-9]{1,18}$/u);
const sourceBinding=(row:Row)=>({sourceId:String(row.manifest.sourceId),sourceVersion:String(row.manifest.sourceVersion),
  sourceSha256:row.source_sha256,acquiredAt:row.manifest.acquiredAt??null,
  nativeResolutionMetres:row.native_resolution,verticalDatum:row.manifest.verticalDatum??null,
  attribution:String(row.manifest.attribution),license:String(row.manifest.license)});

function tileBounds(z:number,x:number,y:number) {
  const latitude=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/2**z)))*180/Math.PI;
  return [x/2**z*360-180,latitude(y+1),(x+1)/2**z*360-180,latitude(y)] as const;
}

export class MapLayerService {
  readonly store=new DiscoveryArtifactStore();
  private readonly reader=new PublishedRasterReader(artifact=>this.store.path(artifact));
  private readonly tiles=new Map<string,Buffer>();
  private readonly pending=new Map<string,Promise<Buffer>>();
  readonly lneg:LnegLocationService;
  readonly geology:PublishedGeologyService;
  private active=0;
  private readonly waiting:(()=>void)[]=[];
  constructor(private readonly pool:Pick<DatabasePool,"query">) {this.geology=new PublishedGeologyService(pool);this.lneg=new LnegLocationService(pool,this.geology);}

  private definition(id:string) {
    const value=definitions.find(d=>d.id===id);
    if(!value)discoveryFail("map_layer_missing","Map layer does not exist");return value;
  }
  private async admit<T>(work:()=>Promise<T>):Promise<T> {
    if(this.waiting.length>=128)discoveryFail("map_layer_busy","Map rendering is busy; retry shortly");
    if(this.active>=4)await new Promise<void>(resolve=>this.waiting.push(resolve));else this.active++;
    try{return await work();}finally{const next=this.waiting.shift();if(next)next();else this.active--;}
  }
  async revision() {return String((await this.pool.query(`SELECT greatest(
    (SELECT coalesce(max(revision),0) FROM rockdev.discovery_map_publications),
    (SELECT coalesce(max(revision),0) FROM rockdev.imagery_overview_publications))::text revision`)).rows[0]!.revision);}
  async imageryCandidates(revision:string,z:number,x:number,y:number){
    await this.checkRevision(revision);
    const rows=await this.pool.query(publishedImageryRowsSql,[revision,...tileBounds(z,x,y),'VISUAL',null,129,z]);
    return publishedImageryCandidates(rows.rows as Row[],this.reader,z,x,y);
  }
  async freezeImagery(bounds:{west:number;south:number;east:number;north:number},revision:string,enabled:boolean){
    await this.checkRevision(revision);
    const rows=enabled?await this.rows([bounds.west,bounds.south,bounds.east,bounds.north],revision,'VISUAL',undefined,501):[];
    // Freeze completed display receipts, not the source TIFFs or live query.
    // Request bounds and the 500-publication cap bound the immutable manifest.
    if(rows.length>500)discoveryFail('map_pack_imagery_budget','Choose a smaller area to freeze all local imagery');
    return FrozenPackImagerySchema.parse({policy:ORTHOPHOTO_SELECTION_POLICY,localPublicationRevision:revision,
      publications:rows.filter(row=>row.receipt.status==='COMPLETED'&&row.receipt.products.some(p=>p.kind==='IMAGERY'))
        .map(row=>({revision:row.revision,source:sourceBinding(row),receipt:row.receipt,
          ...(row.overview?{overview:row.overview}:{}),offlineAllowed:true,redistributionAllowed:true}))});
  }
  private async rows(bounds:readonly number[],revision:string,modality:string,sourceSha?:string,limit=128):Promise<Row[]> {
    revisionSchema.parse(revision);
    const result=await this.pool.query(publishedMapRowsSql,
      [revision,...bounds,modality,sourceSha??null,limit]);
    return result.rows as Row[];
  }
  async catalog(raw:unknown) {
    const query=MapLayerQuerySchema.parse(raw),revision=query.revision??await this.revision();
    await this.checkRevision(revision);
    const bounds=[query.west,query.south,query.east,query.north];
    const visual=await this.rows(bounds,revision,"VISUAL",query.sourceSha256,501);
    const layers=definitions.map(definition=>{
      const rows=visual;
      const sources=[...new Map(rows.map(row=>[row.source_sha256,sourceBinding(row)])).values()];
      const ready=rows.some(row=>row.receipt.products.some(product=>product.kind===definition.kind));
      const params=query.sourceSha256?`?sourceSha256=${query.sourceSha256}`:"";
      const base=`/api/v4/rockdev/map-layer-tiles/${definition.id}/${revision}/{z}/{x}/{y}`;
      const polygons=rows.slice(0,500).flatMap(row=>row.receipt.footprint.type==="Polygon"?
        [row.receipt.footprint.coordinates]:row.receipt.footprint.coordinates);
      return {...definition,revision,availability:ready?"READY":"UNAVAILABLE",
        minimumZoom:13,maximumZoom:19,tiles:`${base}.png${params}`,
        legend:[],
        sources:sources.slice(0,32),sourcesTruncated:sources.length>32||rows.length>500,
        cells:rows.slice(0,500).map(row=>({sourceSha256:row.source_sha256,footprint:row.receipt.footprint})),
        footprint:polygons.length?{type:"MultiPolygon",coordinates:polygons}:null,offlineAllowed:true,delivery:'IMMUTABLE'};
    });
    const geology=await this.geology.current();
    return MapLayerCatalogSchema.parse({schemaVersion:1,contract:"topomare.rockdev.map-layers.v1",revision,generatedAt:new Date().toISOString(),layers:[...layers,await this.lneg.layer(),{
      id:'lneg-rock-types',title:'Rock types',kind:'GEOLOGY',modality:null,revision:geology?.revision??'0',availability:geology?'READY':'UNAVAILABLE',minimumZoom:8,maximumZoom:15,
      tiles:`rocktypes://live/{z}/{x}/{y}?revision=${geology?.revision??'0'}`,legend:[],sources:[],sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
      provider:{title:'LNEG mapped lithology',url:'https://ogcapi.lneg.pt/collections',attribution:'© LNEG · CC BY 4.0',
        note:'Retained mapped units at 1:50,000, 1:200,000 or 1:1,000,000 where available. Mixed units retain all named constituents. Zoom does not increase source accuracy.'},
    }]});
  }
  private async checkRevision(revision:string) {
    revisionSchema.parse(revision);
    if(BigInt(revision)>BigInt(await this.revision()))discoveryFail('map_revision_missing','Map revision has not been published');
  }
  async tile(id:string,revision:string,z:number,x:number,y:number,values=false,sourceSha?:string) {
    const definition=this.definition(id);revisionSchema.parse(revision);
    await this.checkRevision(revision);
    if(!Number.isInteger(z)||z<13||z>19||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)
      discoveryFail("map_tile_coordinates","Map tiles require zoom 13–19 and valid coordinates");
    if(values)discoveryFail("map_layer_missing","Numeric terrain map products have been retired");
    const key=`${id}:${revision}:${z}:${x}:${y}:${values}:${sourceSha??""}`,hit=this.tiles.get(key);if(hit)return hit;
    const existing=this.pending.get(key);if(existing)return existing;
    const task=this.admit(async()=>{
      const rows=await this.rows(tileBounds(z,x,y),revision,definition.modality,sourceSha,129);
      if(rows.length>128)discoveryFail("map_tile_budget","Map tile exceeds its source budget");
      const bytes=await this.reader.tile(rows,definition.kind,z,x,y,values);
      this.tiles.set(key,bytes);while(this.tiles.size>128)this.tiles.delete(this.tiles.keys().next().value!);
      return bytes;
    });this.pending.set(key,task);try{return await task;}finally{this.pending.delete(key);}
  }
  async inspect(id:string,revision:string,coordinates:[number,number][],sourceSha?:string) {
    const definition=this.definition(id);revisionSchema.parse(revision);
    await this.checkRevision(revision);
    if(coordinates.length<1||coordinates.length>64)discoveryFail("map_sample_budget","Choose at most 64 sample points");
    return this.admit(async()=>{
      const samples=[];
      for(const coordinate of coordinates) {
        const [longitude,latitude]=coordinate,z=19,world=2**z*256;
        const px=(longitude+180)/360*world,py=(1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*world;
        const x=Math.floor(px/256),y=Math.floor(py/256),offset=((Math.floor(py)%256)*256+Math.floor(px)%256)*4;
        const rows=await this.rows([longitude-1e-9,latitude-1e-9,longitude+1e-9,latitude+1e-9],revision,definition.modality,sourceSha,16);
        let sample:Record<string,unknown>={coordinate,status:"UNAVAILABLE",value:null};
        for(const row of rows) {
          const pixels=await this.reader.pixels(row,definition.kind,z,x,y,false);
          if(!pixels||pixels[offset+3]===0)continue;
          sample={coordinate,status:"COMPLETE",value:null,
            source:sourceBinding(row),samplingResolutionMetres:Math.max(row.native_resolution,Math.cos(latitude*Math.PI/180)*40075016.68557849/world),
            units:null};break;
        }
        samples.push(sample);
      }
      return MapLayerInspectionSchema.parse({layerId:id,revision,samples});
    });
  }
}
