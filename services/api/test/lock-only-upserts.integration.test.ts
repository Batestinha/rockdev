import {createHash,randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {activateOverlayDisplay} from '../src/rockdev/overlay-display-builder.js';
import {FRONTIER_PIN_MINIMUM_MINUTES,FRONTIER_PIN_MINUTES,pinPointDownloadPlan} from '../src/rockdev/incremental-source-service.js';

// An upsert of values a row already holds still locks and rewrites it: a WAL lock record, a new row version and, on the
// first touch after a checkpoint, a full page. On 11-10 every overlay layer was re-activated each minute and every
// frontier pin was refreshed on every DGT claim. These writes now happen only when something changes.
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const version=async(db:{query:(sql:string,values?:unknown[])=>Promise<{rows:any[]}>},sql:string,values:unknown[])=>
  (await db.query(sql,values)).rows.map(row=>row.ctid as string);
describe.skipIf(!file)('upserts that change nothing write nothing',()=>{
  it('leaves an overlay layer that already shows the release as it is, and switches it when the release changes',async()=>{
    await discoveryDatabaseFixture(file!,async(owner)=>{
      const layer=randomUUID(),first=randomUUID(),second=randomUUID();
      for(const id of [first,second])await owner.query(`INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings)
        VALUES($1,$2,$3,1,'{}','[]')`,[id,layer,createHash('sha256').update(id).digest('hex')]);
      const row=()=>version(owner,'SELECT ctid::text,release_id,failure FROM rockdev.overlay_display_activation WHERE layer_id=$1',[layer]);
      const state=async()=>(await owner.query('SELECT release_id,failure FROM rockdev.overlay_display_activation WHERE layer_id=$1',[layer])).rows;
      await activateOverlayDisplay(owner,layer,first);
      expect(await state()).toEqual([{release_id:first,failure:null}]);
      const created=await row();
      await activateOverlayDisplay(owner,layer,first);
      expect(await row()).toEqual(created);
      // A failed refresh is recorded as before; the next successful pass clears it.
      await owner.query(`UPDATE rockdev.overlay_display_activation SET failure='Display refresh failed; previous complete release retained.' WHERE layer_id=$1`,[layer]);
      await activateOverlayDisplay(owner,layer,first);
      expect(await state()).toEqual([{release_id:first,failure:null}]);
      const cleared=await row();
      await activateOverlayDisplay(owner,layer,second);
      expect(await state()).toEqual([{release_id:second,failure:null}]);
      expect(await row()).not.toEqual(cleared);
    });
  });
  it('refreshes a frontier pin only once less than its minimum remains, and never leaves it shorter-lived than before',async()=>{
    await discoveryDatabaseFixture(file!,async(owner)=>{
      const fresh='a'.repeat(64),ageing='b'.repeat(64),expired='c'.repeat(64),added='d'.repeat(64);
      // Pins reference retained raw files. Only these parent rows skip their own acquisition-job chain, which plays
      // no part here, and only inside this disposable fixture; the pins are checked against them as usual.
      await owner.query("SET LOCAL session_replication_role='replica'");
      await owner.query('INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id) SELECT sha,100,$2 FROM unnest($1::text[]) sha',
        [[fresh,ageing,expired,added],randomUUID()]);
      await owner.query("SET LOCAL session_replication_role='origin'");
      await owner.query(`INSERT INTO rockdev.dgt_frontier_pins(sha256,expires_at) VALUES
        ($1,clock_timestamp()+interval '25 minutes'),($2,clock_timestamp()+interval '19 minutes'),($3,clock_timestamp()-interval '1 minute')`,
        [fresh,ageing,expired]);
      const pins=async()=>Object.fromEntries((await owner.query(`SELECT sha256,ctid::text,
        round(extract(epoch FROM expires_at-clock_timestamp())/60) minutes FROM rockdev.dgt_frontier_pins ORDER BY sha256`)).rows
        .map(row=>[row.sha256,{ctid:row.ctid,minutes:Number(row.minutes)}]));
      const before=await pins();
      await pinPointDownloadPlan(owner as never,{orders:new Map(),missing:[],pins:[fresh,ageing,expired,added]});
      const after=await pins();
      expect(after[fresh]).toEqual(before[fresh]);
      for(const sha of [ageing,expired,added])expect(after[sha]!.minutes).toBe(FRONTIER_PIN_MINUTES);
      expect(after[ageing]!.ctid).not.toBe(before[ageing]!.ctid);
      // Every pin the plan holds now has at least the minimum ahead of it, as the 20-minute refresh gave before.
      expect(Math.min(...Object.values(after).map(pin=>pin.minutes))).toBeGreaterThanOrEqual(FRONTIER_PIN_MINIMUM_MINUTES);
      await pinPointDownloadPlan(owner as never,{orders:new Map(),missing:[],pins:[fresh,ageing,expired,added]});
      expect(await pins()).toEqual(after);
    });
  });
});
