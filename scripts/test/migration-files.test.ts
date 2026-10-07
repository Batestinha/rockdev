import {describe,expect,it} from 'vitest';
import {migrationsThroughTarget,readMigrationFiles} from '../migration-files.js';
describe('immutable migration dependency order',()=>{
  it('runs the replacement-request privilege grant after the table exists',async()=>{
    const files=await readMigrationFiles(),grant=files.findIndex(file=>file.version==='20598_discovery_polygon_replacement_lock_privilege.sql'),
      table=files.findIndex(file=>file.version==='233_polygon_scan_exclusions.sql');
    expect(grant).toBe(table+1);
    const earlier=migrationsThroughTarget(files,'232_temporary_lidar_inputs.sql');
    expect(earlier.some(file=>file.version==='20598_discovery_polygon_replacement_lock_privilege.sql')).toBe(false);
    const throughGrant=migrationsThroughTarget(files,'20598_discovery_polygon_replacement_lock_privilege.sql');
    expect(throughGrant.some(file=>file.version==='233_polygon_scan_exclusions.sql')).toBe(true);
  });
});
