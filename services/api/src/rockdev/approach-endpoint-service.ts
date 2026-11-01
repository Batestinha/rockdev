import type {PoolClient} from 'pg';
import {canonicalJson,approachReachesSector,RockdevSharedApproachError,type ApproachRecordV3} from '@topomare/rockdev-contracts';
import {approachSectorArrival} from '@topomare/rockexplorer/map/approach-clip';
type Db=Pick<PoolClient,'query'>;
/** New or geometrically edited approaches must terminate at their sector.
 * Older geometry remains readable and is marked for explicit repair.
 * Each binding's coordinate is where the path first reaches that sector's current border, so
 * presentation clips the approach there and follows later border changes (reads re-bind). */
export async function bindApproachSectors(db:Db,record:ApproachRecordV3,previous?:ApproachRecordV3,readOnly=false){
 const ids=[...new Set(record.owners.map(o=>o.sectorId))],sectors=(await db.query<{id:string;geometry_revision:string;footprint:{type:'Polygon';coordinates:number[][][]}}>(
  `SELECT id,geometry_revision::text,ST_AsGeoJSON(footprint,15)::jsonb footprint FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])`,[ids])).rows;
 for(const path of record.paths){const old=previous?.paths.find(p=>p.pathId===path.pathId),endpoint=path.coordinates.at(-1)!;
  path.sectorBindings=record.owners.filter(o=>!o.retiredAt&&o.pathId===path.pathId).map(owner=>{
   const sector=sectors.find(s=>s.id===owner.sectorId);if(!sector)throw new RockdevSharedApproachError('invalid_endpoint','The approach sector is unavailable');
   const bound=approachReachesSector(sector.footprint,endpoint);
   const unchanged=old&&canonicalJson(old.coordinates)===canonicalJson(path.coordinates)&&previous?.owners.some(o=>o.sectorId===owner.sectorId&&o.pathId===owner.pathId);
   if(!bound&&!readOnly&&!unchanged)throw new RockdevSharedApproachError('invalid_endpoint','Finish each approach inside its owning sector or on its boundary.');
   const arrival=bound?approachSectorArrival(sector.footprint,path.coordinates)?.coordinate??endpoint:endpoint;
   return {sectorId:owner.sectorId,geometryRevision:Number(sector.geometry_revision),coordinate:arrival,status:bound?'BOUND' as const:'NEEDS_REVIEW' as const};
  });
 }
 return record;
}
