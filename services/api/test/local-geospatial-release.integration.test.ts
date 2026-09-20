import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('release operator attribution',()=>{
  it('requires a retained owner operation and prevents API callers from impersonating it',async()=>{
    await discoveryDatabaseFixture(file!,async(c)=>{
      const operation=randomUUID(),command=randomUUID();
      await c.query(`INSERT INTO rockdev.local_geospatial_release_operations(id,release_id,source_commit,source_tree,command_sha256,command)
        VALUES($1,'isolated-release',$2,$3,$4,'{}')`,[operation,'a'.repeat(40),'b'.repeat(40),'c'.repeat(64)]);
      const insert=()=>c.query(`INSERT INTO rockdev.scanning_commands(id,kind,actor_user_id,request_sha256,response)
        VALUES($1,'APPLY',NULL,$2,'{}') RETURNING actor_user_id,release_operation_id`,[command,'d'.repeat(64)]);
      await c.query('SAVEPOINT no_operation');await expect(insert()).rejects.toThrow(/audited Rockdev owner/);
      await c.query('ROLLBACK TO SAVEPOINT no_operation');
      await c.query("SELECT set_config('rockdev.local_geospatial_release_operation',$1,true)",[operation]);
      await c.query('SAVEPOINT api_actor');await c.query('SET LOCAL ROLE rockdev_api');
      await expect(insert()).rejects.toThrow(/audited Rockdev owner/);
      await expect(c.query('SELECT 1')).rejects.toThrow();
      await c.query('ROLLBACK TO SAVEPOINT api_actor');
      expect((await insert()).rows[0]).toEqual({actor_user_id:null,release_operation_id:operation});
      await c.query('SAVEPOINT retained');
      await expect(c.query('DELETE FROM rockdev.local_geospatial_release_operations WHERE id=$1',[operation])).rejects.toThrow();
      await c.query('ROLLBACK TO SAVEPOINT retained');
    });
  });
});
