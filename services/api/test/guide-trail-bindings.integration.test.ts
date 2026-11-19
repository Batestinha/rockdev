import {randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {guideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {traversePath} from '@topomare/rockexplorer/climbing/approach-network';
import {accessRecord} from '@topomare/rockexplorer/climbing/access-projection';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {bindGuideTrails,deliverGuideTrailUpdates,retireUnboundGuideTrails} from '../src/rockdev/guide-trail-bindings.js';
import {retainPathSections} from '../src/rockdev/path-section-service.js';
import {RockdevTrailService} from '../src/rockdev/trail-service.js';
import {normalizePathTopology,pathNetworkHead} from '../src/rockdev/path-network-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('guidebook and field trail ownership',()=>{
  it('retires the trail an owner record stops binding, keeps it restorable, and never retires one a person touched',async()=>{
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
      const trail=async(id:string)=>(await db.query<{revision:string;retired:boolean;updated_by:string}>(
        `SELECT revision::text,retired_at IS NOT NULL retired,payload->>'updatedBy' updated_by FROM rockdev.authored_trails WHERE id=$1`,[id])).rows[0];
      // A guide walk materializes its trail; a later delivery moves the walk onto another section.
      const walk=randomUUID(),old=randomUUID(),moved=randomUUID();
      await deliver(walk,[guideSection(line(-9.1),old,evidence())]);
      expect(await trail(old)).toMatchObject({revision:'1',retired:false});
      expect(await retireUnboundGuideTrails(db,undefined,false)).toEqual([]);
      await deliver(walk,[guideSection(line(-9.2),moved,evidence())]);
      expect(await trail(old)).toMatchObject({revision:'2',retired:true});
      expect(await trail(moved)).toMatchObject({revision:'1',retired:false});
      // Restorable: the retired revision and the one before it stay in the trail's history, and the retirement is audited.
      expect((await db.query('SELECT revision::int FROM rockdev.authored_trail_revisions WHERE trail_id=$1 ORDER BY revision',[old])).rows.map(r=>r.revision)).toEqual([1,2]);
      expect((await db.query(`SELECT count(*)::int n FROM rockdev.audit_events WHERE target_id=$1 AND action='rockdev.trail.retire'`,[old])).rows[0].n).toBe(1);
      // Replaying the same delivery changes nothing more.
      await deliver(walk,[guideSection(line(-9.2),moved,evidence())]);
      expect(await trail(old)).toMatchObject({revision:'2'});
      // A trail a person has touched stays when its walk is withdrawn; the preview lists nothing to retire.
      const kept=randomUUID(),personal=randomUUID();
      await deliver(kept,[guideSection(line(-9.3),personal,evidence())]);
      // A person renames it through the ordinary trail mutation.
      const trails=new RockdevTrailService(undefined as never),current=await trails.get(personal,db,false);
      await trails.update(randomUUID(),personal,{mutationId:randomUUID(),observedAt:new Date().toISOString(),expectedRevision:current.revision,
        name:'Named by a person',notes:current.notes,difficulty:current.difficulty,geometry:current.geometry,...(current.sections?{sections:current.sections}:{})},db);
      await deliver(kept,[]);
      expect(await trail(personal)).toMatchObject({retired:false});
      expect((await retireUnboundGuideTrails(db,undefined,false)).map(t=>t.id)).not.toContain(personal);
      // A walk withdrawn until its climb is complete keeps its trail: its record still holds the section.
      const pending=randomUUID(),waiting=randomUUID(),section=guideSection(line(-9.4),waiting,evidence());
      await deliver(pending,[section]);
      await deliver(pending,[section],false);
      expect(await trail(waiting)).toMatchObject({revision:'1',retired:false});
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
