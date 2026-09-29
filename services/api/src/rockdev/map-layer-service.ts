import {PublishedRasterReader,publishedMapRowsSql} from "@topomare/rockdev-map-delivery";
import { z } from "zod";
import { MapLayerCatalogSchema, MapLayerQuerySchema, MapLayerInspectionSchema,
  ELEVATION_LEGEND, SLOPE_LEGEND, type MapPublicationReceipt } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { DiscoveryArtifactStore } from "./discovery-artifact-store.js";
import { discoveryFail } from "./discovery-support.js";
import {LnegLocationService} from './lneg-location-service.js';
import {PublishedGeologyService} from './published-geology-service.js';

const definitions = [
  {id:"discovery-imagery",title:"Discovery source imagery",kind:"IMAGERY",modality:"VISUAL"},
  {id:"discovery-elevation",title:"Terrain elevation",kind:"ELEVATION",modality:"LIDAR"},
  {id:"discovery-slope",title:"Terrain slope",kind:"SLOPE",modality:"LIDAR"},
  {id:"discovery-hillshade",title:"Discovery hillshade",kind:"HILLSHADE",modality:"LIDAR"},
  {id:"lidar-source-coverage",title:"Usable LiDAR inputs",kind:"COVERAGE",modality:"LIDAR"},
  {id:"imagery-source-coverage",title:"Usable imagery inputs",kind:"COVERAGE",modality:"VISUAL"},
] as const;
type Row={revision:string;receipt:MapPublicationReceipt;manifest:Record<string,unknown>;source_sha256:string;native_resolution:number};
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
  async revision() {return String((await this.pool.query("SELECT coalesce(max(revision),0)::text revision FROM rockdev.discovery_map_publications")).rows[0]!.revision);}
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
    const [lidar,visual]=await Promise.all([this.rows(bounds,revision,"LIDAR",query.sourceSha256,501),this.rows(bounds,revision,"VISUAL",query.sourceSha256,501)]);
    const jobs=(await this.pool.query(`SELECT j.payload->>'modality' modality,bool_or(j.failure_code IS NOT NULL) failed
      FROM rockdev.discovery_jobs j JOIN rockdev.discovery_scan_footprints f ON f.job_id=(j.payload->>'scanJobId')::uuid
      WHERE j.kind='PUBLISH_MAP_LAYERS' AND j.state IN ('QUEUED','RUNNING')
        AND rockdev.scanning_job_allowed(j)
        AND ($5::text IS NULL OR j.payload->'preparation'->>'sourceManifestSha256'=$5)
        AND f.geometry && ST_MakeEnvelope($1,$2,$3,$4,4326)
      GROUP BY j.payload->>'modality'`,[...bounds,query.sourceSha256??null])).rows;
    const layers=definitions.map(definition=>{
      const rows=definition.modality==="LIDAR"?lidar:visual;
      const sources=[...new Map(rows.map(row=>[row.source_sha256,sourceBinding(row)])).values()];
      const ready=rows.some(row=>row.receipt.products.some(product=>product.kind===definition.kind));
      const pending=jobs.find(job=>job.modality===definition.modality);
      const params=query.sourceSha256?`?sourceSha256=${query.sourceSha256}`:"";
      const base=`/api/v4/rockdev/map-layer-tiles/${definition.id}/${revision}/{z}/{x}/{y}`;
      const values=definition.kind==="ELEVATION"||definition.kind==="SLOPE";
      const polygons=rows.slice(0,500).flatMap(row=>row.receipt.footprint.type==="Polygon"?
        [row.receipt.footprint.coordinates]:row.receipt.footprint.coordinates);
      return {...definition,revision,availability:ready?"READY":pending?(pending.failed?"FAILED":"PUBLISHING"):"UNAVAILABLE",
        minimumZoom:13,maximumZoom:19,tiles:`${base}.png${params}`,
        ...(values?{valueTiles:`${base}.values.png${params}`,encoding:definition.kind==="ELEVATION"?"TERRARIUM":"SLOPE_MILLIDEGREES",units:definition.kind==="ELEVATION"?"m":"°"}:{}),
        legend:definition.kind==="ELEVATION"?ELEVATION_LEGEND:definition.kind==="SLOPE"?SLOPE_LEGEND:[],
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
    revisionSchema.parse(revision);
    await this.checkRevision(revision);
    const definition=this.definition(id);revisionSchema.parse(revision);
    if(!Number.isInteger(z)||z<13||z>19||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)
      discoveryFail("map_tile_coordinates","Map tiles require zoom 13–19 and valid coordinates");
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
    revisionSchema.parse(revision);
    await this.checkRevision(revision);
    const definition=this.definition(id);revisionSchema.parse(revision);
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
          const numeric=definition.kind==="ELEVATION"||definition.kind==="SLOPE";
          const pixels=await this.reader.pixels(row,definition.kind,z,x,y,numeric);
          if(!pixels||pixels[offset+3]===0)continue;
          const packed=pixels[offset]!*65536+pixels[offset+1]!*256+pixels[offset+2]!;
          sample={coordinate,status:"COMPLETE",value:numeric?(definition.kind==="ELEVATION"?packed/256-32768:packed/1000):null,
            source:sourceBinding(row),samplingResolutionMetres:Math.max(row.native_resolution,Math.cos(latitude*Math.PI/180)*40075016.68557849/world),
            units:definition.kind==="ELEVATION"?"m":definition.kind==="SLOPE"?"°":null};break;
        }
        samples.push(sample);
      }
      return MapLayerInspectionSchema.parse({layerId:id,revision,samples});
    });
  }
}
