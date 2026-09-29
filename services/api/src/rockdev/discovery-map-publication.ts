import type {PoolClient} from 'pg';
import type {MapPublicationPayload} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryFail} from './discovery-support.js';

// Historical contracts and receipts remain readable. New work has no display
// publication stage; native measurements are recorded with the scan receipt.
export async function pendingMapPublications(_pool:DatabasePool){return false;}
export async function queueMapPublications(_client:PoolClient){return;}
export async function publishMapProducts(_client:PoolClient,_jobId:string,_payload:MapPublicationPayload,_raw:unknown):Promise<never>{
  discoveryFail('map_products_retired','Discovery raster map publication has been retired');
}
