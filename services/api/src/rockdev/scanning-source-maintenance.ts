import {refreshOverlayDisplays} from './overlay-display-builder.js';
import {refreshIcnfComposite} from './icnf-overlay-service.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction} from './discovery-support.js';
import {claimScanningSourceRefresh,completeScanningSourceRefresh,failScanningSourceRefresh,
  releaseScanningSourceClaim,scheduleDueScanningSourceRefreshes} from './scanning-selection-service.js';
import {acquireScanningSource,scanningSourceAdapters} from './scanning-source-adapters.js';
import {scanningSourceSink} from './scanning-source-staging.js';

const workerActor='00000000-0000-5000-8000-000000000268';

/** One bounded fetch per pass; HTTP runs outside database transactions. Durable
 * claims prevent API replicas from fetching the same attempt, expire after a
 * crash, and fence stale completion. No live snapshot is changed on failure. */
export async function runScanningSourceMaintenancePass(pool:DatabasePool,signal:AbortSignal,
  acquire:typeof acquireScanningSource=acquireScanningSource){
  signal.throwIfAborted();
  await discoveryTransaction(pool,async db=>{
    const locked=(await db.query<{locked:boolean}>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended('scanning-source-maintenance',0)) locked")).rows[0]!.locked;
    if(locked)await scheduleDueScanningSourceRefreshes(db);
  });
  const claim=await claimScanningSourceRefresh(pool,[...scanningSourceAdapters.keys()]);
  if(!claim)return false;
  try{
    if(claim.attempt>3)throw Error('Source refresh repeatedly lost its worker; previous complete snapshot retained.');
    const acquired=await acquire(claim.adapter,AbortSignal.any([signal,AbortSignal.timeout(4*60_000)]),undefined,scanningSourceSink(pool,claim));
    signal.throwIfAborted();
    await completeScanningSourceRefresh(pool,workerActor,{requestId:randomUUID(),snapshotId:claim.snapshotId,
      claimToken:claim.claimToken,...acquired});
  }catch(error){
    if(signal.aborted){await releaseScanningSourceClaim(pool,claim);return false;}
    const failure=error instanceof z.ZodError?'Source data or adapter configuration is invalid.':
      error instanceof Error?error.message:'Source acquisition failed.';
    await failScanningSourceRefresh(pool,workerActor,{requestId:randomUUID(),snapshotId:claim.snapshotId,
      claimToken:claim.claimToken,failure:failure.slice(0,2000)||'Source acquisition failed.'});
  }
  return true;
}

export function startScanningSourceMaintenance(pool:DatabasePool,report:(error:unknown)=>void){
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const pass=async()=>{
    try{await runScanningSourceMaintenancePass(pool,controller.signal);if(!controller.signal.aborted)await refreshIcnfComposite(pool,controller.signal);if(!controller.signal.aborted&&process.env.ROCKDEV_VECTOR_OVERLAYS_ENABLED==='true')await refreshOverlayDisplays(pool,controller.signal);}
    catch(error){if(!controller.signal.aborted)report(error);}
    finally{if(!controller.signal.aborted){timer=setTimeout(()=>{pending=pass();},60_000);timer.unref();}}
  };
  timer=setTimeout(()=>{pending=pass();},5_000);timer.unref();
  return async()=>{controller.abort();if(timer)clearTimeout(timer);await pending;};
}
