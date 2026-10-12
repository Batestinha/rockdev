/** Prepare/qualify immutable map data before selecting a forward-only release. */
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createDatabasePool} from '../services/api/src/database.js';
import {refreshIcnfComposite,icnfTile,identifyIcnf,icnfCatalog} from '../services/api/src/rockdev/icnf-overlay-service.js';
import {icnfLandContains} from '../services/api/src/rockdev/icnf-land-mask.js';
import {LandOverlayService,landOverlayCatalog} from '../services/api/src/rockdev/land-overlay-service.js';
import {LandContextService} from '../services/api/src/rockdev/land-context-service.js';
const mode=process.argv[2],path=process.env.ROCKDEV_DATABASE_URL_FILE;
assert(['--prepare','--verify'].includes(mode??'')&&path&&isAbsolute(path!),'Explicit action and private Rockdev API credential required');
const file=await open(path!,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
try{const info=await file.stat();assert(info.isFile()&&info.size<4096&&(info.mode&0o077)===0);url=(await file.readFile('utf8')).trim();}finally{await file.close();}
const endpoint=new URL(url!);assert(endpoint.pathname==='/rockdev'&&endpoint.hostname==='database'&&endpoint.username==='rockdev_api');
const pool=createDatabasePool(url!);const began=performance.now();
const timed=async<T>(fn:()=>Promise<T>)=>{const start=performance.now(),value=await fn();return {value,milliseconds:Math.round(performance.now()-start)};};
try{
  const previous=(await pool.query('SELECT release_id FROM rockdev.icnf_overlay_activation WHERE singleton')).rows[0].release_id;
  if(mode==='--prepare')assert(await refreshIcnfComposite(pool,AbortSignal.timeout(25*60_000),{activate:false}));
  const release=(await pool.query(`SELECT r.* FROM rockdev.icnf_overlay_releases r
    JOIN rockdev.icnf_terrestrial_masks m ON m.id=r.terrestrial_mask_id
    JOIN rockdev.land_data_sources s ON s.active_release_id=m.land_release_id AND s.key='cos2025' AND s.enabled
    WHERE r.processing_version=2 ORDER BY r.created_at DESC LIMIT 1`)).rows[0];assert(release);
  assert(release.sources.length>0&&release.sources.every((s:{key:string})=>!s.key.startsWith('icnf.prof-')));
  const releaseId=release.id,maskId=release.terrestrial_mask_id;
  const stats=(await pool.query(`SELECT kind,zoom_band,count(*)::int parts,sum(ST_NPoints(geometry))::int vertices,
    bool_and(ST_IsValid(geometry)) valid FROM rockdev.icnf_overlay_parts WHERE release_id=$1 GROUP BY kind,zoom_band ORDER BY kind,zoom_band`,[releaseId])).rows;
  assert(stats.length&&stats.every(s=>s.valid));
  // Indexed masks are gathered only around one subdivided display part. Never
  // form an unsimplified national union just to validate its coastline.
  let cursor=-1,checked=0;
  for(;;){
    const result=await pool.query(`WITH inputs AS MATERIALIZED(SELECT part,geometry FROM rockdev.icnf_overlay_parts
      WHERE release_id=$1 AND kind='fill' AND zoom_band=16 AND part>$3 ORDER BY part LIMIT 64),
      clipped AS(SELECT p.part,ST_Difference(p.geometry,ST_Difference(coalesce(m.land,ST_GeomFromText('POLYGON EMPTY',3857)),coalesce(m.water,ST_GeomFromText('POLYGON EMPTY',3857)))) outside
        FROM inputs p CROSS JOIN LATERAL(SELECT ST_UnaryUnion(ST_Collect(geometry) FILTER(WHERE kind='land')) land,
          ST_UnaryUnion(ST_Collect(geometry) FILTER(WHERE kind='water')) water FROM rockdev.icnf_terrestrial_mask_parts
          WHERE mask_id=$2 AND geometry&&p.geometry) m)
      SELECT count(*)::int n,max(part) last,coalesce(max(ST_Area(outside)),0) outside_area FROM clipped`,[releaseId,maskId,cursor]);
    const row=result.rows[0];if(!row.n)break;assert(row.outside_area<.01,'Published fill escapes the terrestrial mask');checked+=row.n;cursor=row.last;
    assert(checked<=200000,'Qualification bound exceeded');
  }
  const tiles=[];
  for(const [lon,lat,z] of [[-8.4,40.3,0],[-8.4,40.3,6],[-9.09,38.44,12],[-9.09,38.44,15]]){
    const x=Math.floor((lon!+180)/360*2**z!),y=Math.floor((1-Math.asinh(Math.tan(lat!*Math.PI/180))/Math.PI)/2*2**z!);
    const result=await timed(()=>icnfTile(pool,{releaseId,z,x,y}));tiles.push({lon,lat,z,bytes:result.value.length,milliseconds:result.milliseconds});
  }assert(tiles[0]!.bytes>0);
  const water=(await pool.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_PointOnSurface(geometry),4326))::jsonb point
    FROM rockdev.icnf_terrestrial_mask_parts WHERE mask_id=$1 AND kind='water' ORDER BY part LIMIT 1`,[maskId])).rows[0].point.coordinates;
  for(const coordinate of [[-10,38],water]){assert(!await icnfLandContains(pool,maskId,coordinate as [number,number]));assert.equal((await identifyIcnf(pool,{coordinate,releaseId})).items.length,0);}
  const land=new LandContextService(pool),service=new LandOverlayService(land),catalog=await landOverlayCatalog(pool);assert.equal(catalog.length,2);
  const refloaPoint=(await pool.query(`SELECT ST_AsGeoJSON(ST_PointOnSurface(f.geometry))::jsonb point FROM rockdev.scanning_source_packages p
    JOIN rockdev.scanning_source_features f ON f.snapshot_id=p.active_snapshot_id WHERE p.key='icnf.refloa-rf' ORDER BY f.feature_key LIMIT 1`)).rows[0].point.coordinates;
  const landTiles=[];
  for(const layer of catalog)for(const [lon,lat,z] of [[-9.09,38.44,13],[-8.4,40.3,13],[refloaPoint[0],refloaPoint[1],13]]){
    const x=Math.floor((lon!+180)/360*2**z!),y=Math.floor((1-Math.asinh(Math.tan(lat!*Math.PI/180))/Math.PI)/2*2**z!);
    const result=await timed(()=>service.tile(pool,{sourceId:layer.id,snapshotId:layer.snapshotId,z,x,y}));landTiles.push({key:layer.key,lon,lat,z,bytes:result.value.length,milliseconds:result.milliseconds});
  }assert(landTiles.some(t=>t.key==='land.classification'&&t.bytes>0));assert(landTiles.some(t=>t.key==='land.ownership'&&t.bytes>0));
  const active=(await pool.query('SELECT release_id FROM rockdev.icnf_overlay_activation WHERE singleton')).rows[0].release_id;
  if(mode==='--prepare')assert.equal(active,previous,'Preparation must not activate');else {assert.equal(active,releaseId);assert.equal((await icnfCatalog(pool)).layer.status,'READY');}
  const mask=(await pool.query('SELECT manifest FROM rockdev.icnf_terrestrial_masks WHERE id=$1',[maskId])).rows[0].manifest;
  console.log(JSON.stringify({passed:true,releaseId,previous,activated:mode==='--verify',processingVersion:2,sourceCount:release.sources.length,
    sourceKeys:release.sources.map((s:{key:string})=>s.key),maskId,mask,checkedFullResolutionParts:checked,stats,tiles,landTiles,milliseconds:Math.round(performance.now()-began)}));
}finally{await pool.end();}
