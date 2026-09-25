import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('place human provenance against PostGIS',()=>{
  it('does not attribute a child stage refresh to its parent',async()=>{
    await discoveryDatabaseFixture(file!,async client=>{
      const exists=await client.query(`SELECT 1 FROM information_schema.columns
        WHERE table_schema='rockdev' AND table_name='boulders' AND column_name='last_human_editor_id'`);
      if(!exists.rowCount)await client.query(await readFile(
        new URL('../../../db/migrations/154_place_human_provenance.sql',import.meta.url),'utf8'));
      const creator=randomUUID(),editor=randomUUID(),region=randomUUID(),area=randomUUID(),sector=randomUUID(),child=randomUUID();
      await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-provenance-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),creator]);
      await client.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        VALUES($1,'REGION',0,'Original name','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[region,creator]);
      for(const [id,parent,kind,depth] of [[area,region,'AREA',1],[sector,area,'SECTOR',2]] as const)
        await client.query(`INSERT INTO rockdev.development_place_containers
          (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
          VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'DEVELOPMENT_STARTED',
            ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),
            'AUTOMATIC','AUTOMATIC','DIRECT',$5)`,[id,kind,parent,depth,creator]);
      await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[editor]);
      await client.query(`INSERT INTO rockdev.boulders
        (id,site_id,name,source_kind,created_by,place_epoch,parent_place_id,location,position_source,
         creation_origin,standalone_lifecycle,feature_kind,membership_mode)
        VALUES($1,NULL,'Child','DIRECT',$2,2,$3,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER','AUTOMATIC')`,[child,editor,sector]);
      expect((await client.query(`SELECT last_human_editor_id,eligible_leaf_count,advanced_leaf_count
        FROM rockdev.development_place_containers WHERE id=$1`,[region])).rows[0]).toMatchObject({
        last_human_editor_id:creator,eligible_leaf_count:1,advanced_leaf_count:0});
      await client.query("UPDATE rockdev.development_place_containers SET name='Renamed by editor',aggregate_revision=aggregate_revision+1 WHERE id=$1",[region]);
      expect((await client.query('SELECT last_human_editor_id FROM rockdev.development_place_containers WHERE id=$1',[region])).rows[0]
        .last_human_editor_id).toBe(editor);
    });
  },30_000);
});
