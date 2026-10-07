import {describe,expect,it} from 'vitest';
import {migrationsThroughTarget,readMigrationFiles} from '../migration-files.js';

describe('isolated discovery candidate projection hotfix',()=>{
  it('advances the live 263 frontier without selecting unrelated cutovers',async()=>{
    const migrations=await readMigrationFiles();
    const before=migrationsThroughTarget(migrations,'263_scanning_liveness_recovery.sql');
    const hotfix=migrationsThroughTarget(migrations,'26301_discovery_candidate_projection.sql');
    expect(hotfix.slice(0,-1)).toEqual(before);
    expect(hotfix.at(-1)?.version).toBe('26301_discovery_candidate_projection.sql');
    expect(hotfix.some(m=>/^26[4-9]_|^270_/u.test(m.version))).toBe(false);
  });

  it('uses the exact parity-tested future projection definition',async()=>{
    const migrations=await readMigrationFiles();
    const hotfix=migrations.find(m=>m.version==='26301_discovery_candidate_projection.sql')!;
    const future=migrations.find(m=>m.version==='270_discovery_candidate_projection.sql')!;
    expect(hotfix.sql.endsWith(future.sql)).toBe(true);
  });
});
