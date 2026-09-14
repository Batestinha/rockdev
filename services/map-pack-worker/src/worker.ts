import { NationalMapPackWorker } from "./national-worker.js";
import { RetiredMapPackRetention } from "./retired-map-pack-retention.js";
import type { Pool } from "pg";
import type { MapPackWorkerConfig } from "./config.js";

export class MapPackWorker {
  constructor(private readonly pool:Pool,private readonly config:MapPackWorkerConfig) {}
  async runOnce():Promise<boolean> {
    const client=await this.pool.connect();let locked=false;
    try {
      locked=(await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended('rockdev:map-pack-store',0)) AS locked")).rows[0]?.locked===true;
      if(!locked)return false;
      if(await new RetiredMapPackRetention(this.config).runOnce(client))return true;
      return await new NationalMapPackWorker(this.config).step(client);
    }finally{if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('rockdev:map-pack-store',0))").catch(()=>undefined);client.release();}
  }
}
