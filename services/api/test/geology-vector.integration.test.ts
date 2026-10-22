import {describe,expect,it} from 'vitest';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import sharp from 'sharp';
import {GEOLOGY_VECTOR_TILE_SQL,geologicalUnitColor,geologyVectorPng} from '@topomare/rockdev-map-delivery';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {DGT_REFRESH_SCOPE_SQL} from '../../../scripts/lib/dataset-refresh-dgt.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('geology vectors and retained DGT scope',()=>{
  it('renders source polygons and holes, masks coarser coverage, and omits rectangular tile-edge outlines',async()=>{
    await discoveryDatabaseFixture(file!,async(db)=>{
      const record=(unitId:string,scale:number,coordinates:number[][][])=>({unitId,name:unitId,lithology:'granite',age:null,scale,color:geologicalUnitColor({name:unitId,lithology:'granite',age:null}),geometry:{type:'Polygon',coordinates}});
      // z=8 x=128 y=127 spans longitude 0..1.40625, latitude 0..1.4061.
      const rectangle=(w:number,s:number,e:number,n:number)=>[[w,s],[e,s],[e,n],[w,n],[w,s]];
      const coarse=record('coarse',1000000,[rectangle(-1,-1,2,2)]);
      const fine=record('fine',50000,[rectangle(.2,.2,.9,.9),rectangle(.4,.4,.6,.6).reverse()]);
      const {bytes}=(await db.query(GEOLOGY_VECTOR_TILE_SQL,[JSON.stringify([coarse,fine]),8,128,127])).rows[0];
      const layer=new VectorTile(new Pbf(bytes)).layers.units!;
      const features=Array.from({length:layer.length},(_,i)=>layer.feature(i));
      expect(features.filter(f=>f.properties.kind==='fill').map(f=>f.properties.unitId).sort()).toEqual(['coarse','fine']);
      expect(features.find(f=>f.properties.unitId==='fine'&&f.properties.kind==='fill')!.loadGeometry()).toHaveLength(2);
      for(const f of features.filter(f=>f.properties.kind==='boundary'))for(const ring of f.loadGeometry())for(let i=1;i<ring.length;i++){
        const a=ring[i-1]!,b=ring[i]!;expect(a.x===b.x&&(a.x===0||a.x===4096)||a.y===b.y&&(a.y===0||a.y===4096)).toBe(false);
      }
      const {data,info}=await sharp(await geologyVectorPng(bytes)).raw().toBuffer({resolveWithObject:true});
      expect([info.width,info.height]).toEqual([256,256]);expect(data.some(v=>v!==0)).toBe(true);
      // The single-scale fast path must keep holes and suppress only artificial tile edges.
      const single=record('single',1000000,[rectangle(-1,-1,2,2),rectangle(.4,.4,.6,.6).reverse()]);
      const singleBytes=(await db.query(GEOLOGY_VECTOR_TILE_SQL,[JSON.stringify([single]),8,128,127])).rows[0].bytes;
      const singleLayer=new VectorTile(new Pbf(singleBytes)).layers.units!;
      const singleFeatures=Array.from({length:singleLayer.length},(_,i)=>singleLayer.feature(i));
      expect(singleFeatures.find(f=>f.properties.kind==='fill')!.loadGeometry()).toHaveLength(2);
      for(const f of singleFeatures.filter(f=>f.properties.kind==='boundary'))for(const ring of f.loadGeometry())for(let i=1;i<ring.length;i++){
        const a=ring[i-1]!,b=ring[i]!;expect(a.x===b.x&&(a.x===0||a.x===4096)||a.y===b.y&&(a.y===0||a.y===4096)).toBe(false);
      }
      const empty=(await db.query(GEOLOGY_VECTOR_TILE_SQL,['[]',8,128,127])).rows[0].bytes;expect(empty.length).toBe(0);
    });
  });
  it('recovers only an exact historic native cell, even when its current preview pointer changed',async()=>{
    await discoveryDatabaseFixture(file!,async(db)=>{
      // Substitute only the retained input relation; execute the production resolver unchanged.
      const sql=DGT_REFRESH_SCOPE_SQL.replace('FROM rockdev.dgt_acquisition_previews p WHERE p.id=$1',
        `FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1::jsonb),4326) geometry,'["ORTOS_2025"]'::jsonb collection_keys) p`);
      const geometry=(await db.query(`SELECT ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(
        ST_MakeEnvelope(-80512,-112512,-71488,-103488,3763),1000),4326)))::jsonb geometry`)).rows[0].geometry;
      expect((await db.query(sql,[JSON.stringify(geometry)])).rows[0]).toMatchObject({cell_x:-10,cell_y:-14,geometry});
      const changed=structuredClone(geometry);changed.coordinates[0][1][0]+=.00001;
      expect((await db.query(sql,[JSON.stringify(changed)])).rows[0]).toMatchObject({cell_x:null,cell_y:null});
    });
  });
});
