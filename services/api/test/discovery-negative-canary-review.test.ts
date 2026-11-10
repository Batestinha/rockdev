import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';

// A NEGATIVE canary cell is boulder-free by choice; its candidates are false-positive
// measurements for the LiDAR health card, never review leads.
describe('detector review map',()=>{
  it('hides candidates in NEGATIVE canary cells and keeps known-boulder canaries',()=>{
    const source=readFileSync(new URL('../src/rockdev/discovery-service.ts',import.meta.url),'utf8');
    const map=source.slice(source.indexOf('  async map('),source.indexOf('  async map(')+6000);
    expect(map).toMatch(/discovery_canary_cells canary WHERE canary\.kind='NEGATIVE'/u);
    expect(map).toMatch(/floor\(ST_X\(ST_Transform\(discovery_candidates\.location,3763\)\)\/512\)::int/u);
    expect(map).not.toMatch(/NOT rockdev\.discovery_in_canary_cell\(/u);
  });
});
