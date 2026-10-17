import type {DatabasePool} from '../database.js';
import {CatalogScoutingContextService} from './catalog-scouting-context.js';
import {discoveryTransaction} from './discovery-support.js';
/** Refresh only the unauthenticated public view. Sector reference points stay
 * points: intersecting a processing cell never asserts a boulder-field extent. */
export async function refreshPublicScoutingContext(pool:DatabasePool,feed:CatalogScoutingContextService){
  const result=await feed.read({bbox:'-10,36,-6,43'});
  if(!result.complete)throw new Error('public_scouting_context_incomplete');
  const items=result.items.filter(v=>v.independentOfScanner&&['FEATURE_POSITION','BOULDER_AREA'].includes(v.kind));
  await discoveryTransaction(pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('public-catalog-scouting-cache',0))");
    await c.query('DELETE FROM rockdev.catalog_scouting_context_cache');
    for(const item of items){
      const geometry=item.location.extent??item.location.normalized!.geometry;
      await c.query(`INSERT INTO rockdev.catalog_scouting_context_cache(reference_key,reference,kind,geometry,through_sequence,read_at,expires_at)
        VALUES($1,$2,$3,ST_GeomFromGeoJSON($4),$5,$6,$6::timestamptz+interval '15 minutes')`,
      [JSON.stringify(item.reference),JSON.stringify(item.reference),item.kind,JSON.stringify(geometry),result.through,result.readAt]);
    }
  });
  return {through:result.through,count:items.length};
}
export function startPublicScoutingContextCache(pool:DatabasePool,feed:CatalogScoutingContextService,onError:(error:unknown)=>void){
  let pending:Promise<unknown>|undefined,stopped=false;
  const tick=()=>{if(stopped||pending)return;pending=refreshPublicScoutingContext(pool,feed).catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(tick,5*60_000);timer.unref();tick();
  return async()=>{stopped=true;clearInterval(timer);await pending;};
}
