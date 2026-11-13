import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {GeographyProfileSchema,geographyDatabaseArea,geographyContains,geographyRegion,type GeographyProfile} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
let active:GeographyProfile|undefined;
export const geographyProfile=()=>active;
export const workingAreaContains=(point:readonly [number,number])=>active?geographyContains(active.workingArea,point):true;
export const workingRegion=(point:readonly [number,number])=>active?geographyRegion(active,point):undefined;
export async function loadGeographyProfile(path:string):Promise<GeographyProfile>{
  if(!isAbsolute(path))throw Error('Geography profile path must be absolute');
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=await h.stat();if(!stat.isFile()||stat.size<2||stat.size>8*1024**2)throw Error('Invalid geography profile file');return GeographyProfileSchema.parse(JSON.parse(await h.readFile('utf8')));}
  finally{await h.close();}
}
/** A worker process (the discovery import, for one) uses the profile the API activated: it reads it
 * from the database and never activates one itself. Needs SELECT on the profile tables (rockdev_owner). */
export async function useActiveGeographyProfile(db:Pick<DatabasePool,'query'>):Promise<GeographyProfile|undefined>{
  const row=(await db.query('SELECT p.body FROM rockdev.geography_active_profile a JOIN rockdev.geography_profiles p ON p.id=a.profile_id AND p.revision=a.revision WHERE a.singleton')).rows[0];
  active=row?GeographyProfileSchema.parse(row.body):undefined;return active;
}
export async function activateGeographyProfile(pool:DatabasePool,profile:GeographyProfile){
  const parsed=GeographyProfileSchema.parse(profile),json=JSON.stringify(parsed),digest=createHash('sha256').update(json).digest('hex');
  const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:geography-profile',0))");
    const current=(await c.query('SELECT p.sha256 FROM rockdev.geography_active_profile a JOIN rockdev.geography_profiles p ON p.id=a.profile_id AND p.revision=a.revision WHERE a.singleton')).rows[0];
    const old=(await c.query('SELECT sha256 FROM rockdev.geography_profiles WHERE id=$1 AND revision=$2',[parsed.id,parsed.revision])).rows[0];
    if(old&&old.sha256!==digest)throw Error('Geography profile revision is immutable');
    await c.query('INSERT INTO rockdev.geography_profiles(id,revision,sha256,body,working_area) VALUES($1,$2,$3,$4,ST_Multi(ST_WrapX(ST_SetSRID(ST_GeomFromGeoJSON($5),4326),180,-360))) ON CONFLICT DO NOTHING',[parsed.id,parsed.revision,digest,json,geographyDatabaseArea(parsed.workingArea)?JSON.stringify(geographyDatabaseArea(parsed.workingArea)):null]);
    await c.query('INSERT INTO rockdev.geography_active_profile(singleton,profile_id,revision) VALUES(true,$1,$2) ON CONFLICT(singleton) DO UPDATE SET profile_id=excluded.profile_id,revision=excluded.revision',[parsed.id,parsed.revision]);
    for(const r of parsed.regions)await c.query('INSERT INTO rockdev.geographic_regions(id,label,area,crs) VALUES($1,$2,ST_Multi(ST_WrapX(ST_SetSRID(ST_GeomFromGeoJSON($3),4326),180,-360)),$4) ON CONFLICT(id) DO UPDATE SET label=excluded.label,area=excluded.area,crs=excluded.crs',[r.id,r.label,JSON.stringify(geographyDatabaseArea(r.area)),r.crs??null]);
    for(const region of parsed.regions)await c.query('INSERT INTO rockdev.national_processing_control(territory) VALUES($1) ON CONFLICT DO NOTHING',[region.id]);
    if(current?.sha256!==digest)await c.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.geography','rockdev.geography.activated','rockdev.geography',$1,$2::jsonb)`,[parsed.id,JSON.stringify({id:parsed.id,revision:parsed.revision,sha256:digest})]);
    await c.query('COMMIT');active=parsed;
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
