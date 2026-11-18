import {randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {guideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {traversePath} from '@topomare/rockexplorer/climbing/approach-network';
import {accessRecord} from '@topomare/rockexplorer/climbing/access-projection';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {bindGuideTrails,deliverGuideTrailUpdates} from '../src/rockdev/guide-trail-bindings.js';
import {retainPathSections} from '../src/rockdev/path-section-service.js';
import {normalizePathTopology,pathNetworkHead} from '../src/rockdev/path-network-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('guidebook and field trail ownership',()=>{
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
