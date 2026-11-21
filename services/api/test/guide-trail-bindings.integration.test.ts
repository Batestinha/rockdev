import {randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {guideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {traversePath} from '@topomare/rockexplorer/climbing/approach-network';
import {accessRecord} from '@topomare/rockexplorer/climbing/access-projection';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {GUIDE_IMPORTER,bindGuideTrails,deliverGuideTrailUpdates,importedGuideTrails,reconcileGuideTrails,retireImportedGuideTrails} from '../src/rockdev/guide-trail-bindings.js';
import {attachTrailRun,retainPathSections} from '../src/rockdev/path-section-service.js';
import {RockdevTrailService} from '../src/rockdev/trail-service.js';
import {PathNetworkService,normalizePathTopology,pathNetworkHead} from '../src/rockdev/path-network-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('guidebook and field trail ownership',()=>{
  it('imports make no trails; an earlier import\'s trail goes when nothing shown uses it and never comes back; a person\'s is never touched',async()=>{
    await discoveryDatabaseFixture(file!,async(db)=>{
      const sourceId=randomUUID(),evidence=()=>({sourceId,edition:randomUUID(),recordedAt:'2025-01-01T00:00:00Z',evidenceId:randomUUID()});
      const line=(x:number):[number,number][]=>[[x,38.3],[x-0.001,38.3],[x-0.002,38.3]];
      const revisions=new Map<string,number>();
      const deliver=async(wrapper:string,sections:ReturnType<typeof guideSection>[],available=true)=>{
        const revision=(revisions.get(wrapper)??0)+1;revisions.set(wrapper,revision);
        const record={...accessRecord(wrapper,'PATH_SEGMENT','Walk','PUBLIC'),revision,...(available?{}:{stage:'ARCHIVED' as const}),sources:[{sourceId,subjectId:wrapper}],
          line:{type:'LineString' as const,coordinates:sections[0]?.coordinates??line(-9.5)},pathSections:sections,
          traceComparisons:sections.length?[{proofSha256:'a'.repeat(64),graphSha256:null,first:0,last:2,outcome:'GUIDEBOOK' as const}]:[]};
        await db.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,$5,$4,$2,$3)
          ON CONFLICT(id) DO UPDATE SET revision=EXCLUDED.revision,available=EXCLUDED.available,record=EXCLUDED.record`,[wrapper,[wrapper],JSON.stringify(record),available,revision]);
        await bindGuideTrails(db,record as never,available);
      };
      // The approach a sector shows over a walk (its terminal decides whether it is drawn; obsolete still is).
      const show=async(approach:string,holder:string,outcome:'CROSSED'|'STARTS_INSIDE'='CROSSED',obsolete=false)=>{
        const revision=(revisions.get(approach)??0)+1;revisions.set(approach,revision);
        const record={...accessRecord(approach,'APPROACH','Approach','PUBLIC'),revision,segmentIds:[holder],
          approachTerminal:{outcome,cut:null,extensionId:null,route:null,gapMetres:null,outlineSha256:'b'.repeat(64)},
          ...(obsolete?{obsolete:{reason:'LEGACY_PIPELINE',since:'2026-11-20T00:00:00Z',sourceIds:[sourceId]}}:{})};
        await db.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,$3,true,$4,$2)
          ON CONFLICT(id) DO UPDATE SET revision=EXCLUDED.revision,record=EXCLUDED.record`,[approach,JSON.stringify(record),revision,[approach]]);
      };
      const trail=async(id:string)=>(await db.query<{revision:string;retired:boolean;updated_by:string}>(
        `SELECT revision::text,retired_at IS NOT NULL retired,payload->>'updatedBy' updated_by FROM rockdev.authored_trails WHERE id=$1`,[id])).rows[0];
      const liveOn=async(segment:string)=>(await db.query<{id:string}>(`SELECT t.id::text FROM rockdev.path_segment_uses u JOIN rockdev.authored_trails t
        ON t.id=u.owner_id AND t.revision=u.owner_revision AND t.retired_at IS NULL WHERE u.owner_kind='TRAIL' AND u.segment_id=$1`,[segment])).rows.map(r=>r.id);
      // Imports make no trails (user 11-21): the walk's section joins the path network and no "<place> trail N" is drawn.
      const walk=randomUUID(),approach=randomUUID(),old=randomUUID(),moved=randomUUID();
      const oldSection=guideSection(line(-9.1),old,evidence());
      await deliver(walk,[oldSection]);await show(approach,walk);
      expect(await pathNetworkHead(db,old)).toBeTruthy();
      expect(await liveOn(old)).toEqual([]);expect(await trail(old)).toBeUndefined();
      // Nor is it offered as network: not to drawing or joining, not to the owner's terminal routing (approach-trails).
      const network=new PathNetworkService(db as never,undefined as never);
      const offered=async()=>(await network.list({bbox:[-10,38,-9,39],limit:100})).sections.map(s=>s.metadata.segmentId);
      expect(await offered()).not.toContain(old);
      // A trail an earlier import made (before 11-21) stays while a shown walk uses it.
      const legacy=async(section:ReturnType<typeof guideSection>)=>{await attachTrailRun(db,GUIDE_IMPORTER,randomUUID(),[section]);return section.path!.segmentId;};
      await legacy(oldSection);
      expect(await trail(old)).toMatchObject({revision:'1',retired:false});
      expect(await reconcileGuideTrails(db,false)).toEqual({retire:[]});
      // The walk moves onto another section: the old trail serves nothing shown and is retired, audited; the new one gets none.
      await deliver(walk,[guideSection(line(-9.2),moved,evidence())]);
      expect((await reconcileGuideTrails(db,false)).retire.map(t=>t.id)).toEqual([old]);
      expect(await trail(old)).toMatchObject({revision:'1',retired:false});
      await reconcileGuideTrails(db);
      expect(await trail(old)).toMatchObject({revision:'2',retired:true});
      expect(await liveOn(moved)).toEqual([]);
      expect((await db.query('SELECT revision::int FROM rockdev.authored_trail_revisions WHERE trail_id=$1 ORDER BY revision',[old])).rows.map(r=>r.revision)).toEqual([1,2]);
      expect((await db.query(`SELECT count(*)::int n FROM rockdev.audit_events WHERE target_id=$1 AND action='rockdev.trail.retire'`,[old])).rows[0].n).toBe(1);
      // Its walk delivered again on the same section never brings it back (user 11-21: never restore).
      await deliver(walk,[oldSection]);
      expect(await reconcileGuideTrails(db)).toEqual({retire:[]});
      expect(await liveOn(old)).toEqual([]);
      // A walk that starts inside its sector is not drawn, so its trail goes; an obsolete walk is still drawn, so its trail stays.
      const inside=randomUUID(),stale=randomUUID();
      const insideSection=guideSection(line(-9.6),randomUUID(),evidence()),staleSection=guideSection(line(-9.7),randomUUID(),evidence());
      await deliver(inside,[insideSection]);await show(randomUUID(),inside,'STARTS_INSIDE');
      await deliver(stale,[staleSection]);await show(randomUUID(),stale,'CROSSED',true);
      const insideTrail=await legacy(insideSection),staleTrail=await legacy(staleSection);
      expect((await reconcileGuideTrails(db,false)).retire.map(t=>t.id)).toEqual([insideTrail]);
      // A trail a person has touched is never retired, even when nothing shows it.
      const kept=randomUUID(),personalSection=guideSection(line(-9.3),randomUUID(),evidence());
      await deliver(kept,[personalSection]);const personal=await legacy(personalSection);
      const trails=new RockdevTrailService(undefined as never),current=await trails.get(personal,db,false);
      await trails.update(randomUUID(),personal,{mutationId:randomUUID(),observedAt:new Date().toISOString(),expectedRevision:current.revision,
        name:'Named by a person',notes:current.notes,difficulty:current.difficulty,geometry:current.geometry,...(current.sections?{sections:current.sections}:{})},db);
      await deliver(kept,[]);
      expect((await reconcileGuideTrails(db,false)).retire.map(t=>t.id)).not.toContain(personal);
      await reconcileGuideTrails(db);
      expect(await trail(personal)).toMatchObject({retired:false});
      // The one-off clearing takes exact ids at their revisions, all or nothing, and never a person's trail.
      const listed=(await importedGuideTrails(db)).map(t=>({id:t.id,revision:t.revision}));
      expect(listed.map(t=>t.id)).toEqual([staleTrail]);
      await expect(retireImportedGuideTrails(db,[...listed,{id:personal,revision:current.revision+1}])).rejects.toThrow(personal);
      await expect(retireImportedGuideTrails(db,[{id:staleTrail,revision:9}])).rejects.toThrow(staleTrail);
      expect(await trail(staleTrail)).toMatchObject({retired:false});
      expect((await retireImportedGuideTrails(db,listed,false)).map(t=>t.id)).toEqual([staleTrail]);
      expect(await trail(staleTrail)).toMatchObject({retired:false});
      expect((await retireImportedGuideTrails(db,listed)).map(t=>t.id)).toEqual([staleTrail]);
      expect(await trail(staleTrail)).toMatchObject({retired:true});
      expect(await trail(personal)).toMatchObject({retired:false});
      expect(await importedGuideTrails(db)).toEqual([]);
      // The walk the trail served is still shown, and no trail comes back for it.
      expect(await reconcileGuideTrails(db)).toEqual({retire:[]});
      expect(await liveOn(staleSection.path!.segmentId)).toEqual([]);
    });
  });
  it('a guide import reused by two owner walks shares one physical ID and one survey update',async()=>{
    await discoveryDatabaseFixture(file!,async(db)=>{
      const id=randomUUID(),sourceId=randomUUID(),subjectId=randomUUID(),actor=randomUUID();
      const section=guideSection([[-9,38],[-9.001,38],[-9.002,38]],id,
        {sourceId,edition:randomUUID(),recordedAt:'2025-01-01T00:00:00Z',evidenceId:randomUUID()});
      const walks=[randomUUID(),randomUUID()];
      for(const wrapper of walks){
        const record={...accessRecord(wrapper,'PATH_SEGMENT','Walk','PUBLIC'),sources:[{sourceId,subjectId}],
          line:{type:'LineString' as const,coordinates:section.coordinates},pathSections:[section],traceComparisons:[{proofSha256:'a'.repeat(64),graphSha256:null,first:0,last:2,outcome:'GUIDEBOOK' as const}]};
        await db.query('INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,1,true,$2,$3)',[wrapper,[wrapper],JSON.stringify(record)]);
        await bindGuideTrails(db,record,true);
        await bindGuideTrails(db,record,true);
      }
      expect((await db.query('SELECT count(*)::int n FROM rockdev.path_segment_revisions WHERE segment_id=$1',[id])).rows[0].n).toBe(1);
      const head=(await pathNetworkHead(db,id))!.record;
      const nodes=head.topology.nodeIds,anchors=[{start:nodes[1]!,end:nodes[2]!,fraction:.5},{start:nodes[0]!,end:nodes[1]!,fraction:.5}] as const;
      const traversal={fromFraction:.75,toFraction:.25,anchors:[...anchors] as [typeof anchors[0],typeof anchors[1]]};
      const partial={...section,traversal,coordinates:traversePath(head.coordinates,traversal)};
      await normalizePathTopology(db,[partial]);
      expect(partial.traversal.fromFraction).toBeCloseTo(.75);
      expect(partial.traversal.toFraction).toBeCloseTo(.25);
      const changed={...section,path:{...head.metadata,revision:2,classification:'PHYSICAL_PATH' as const,
        evidence:{...head.metadata.evidence,method:'ON_SITE' as const,surveyedAt:'2026-11-17',observerUserId:actor}},
        coordinates:[section.coordinates[0]!,[-9.001,38.0001] as [number,number],section.coordinates[2]!]};
      await retainPathSections(db,actor,randomUUID(),[changed],{kind:'TRAIL',id,revision:2});
      const update=vi.fn(async()=>({status:'APPLIED',revision:2}));
      await deliverGuideTrailUpdates(db,{updateTrailSections:update} as unknown as ClimbingClient);
      expect(update.mock.calls.map(call=>(call as unknown as [{recordId:string}])[0].recordId).sort()).toEqual(walks.sort());
      for(const call of update.mock.calls)expect(call).toMatchObject([{sections:[{path:{segmentId:id,revision:2},coordinates:changed.coordinates}]}]);
    });
  });
});
