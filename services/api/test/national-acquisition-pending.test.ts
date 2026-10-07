import {describe,expect,it,vi} from 'vitest';
import type {DatabasePool} from '../src/database.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';

describe('national acquisition pending admission',()=>{
  it('reduces an active scanning plan to its compiled frontier before reading queued cells',async()=>{
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes('discovery_geographic_control'))return {rows:[{plan_id:'10000000-0000-4000-8000-000000000001'}],rowCount:1};
      if(sql.includes("cell.state IN ('PREVIEW','DOWNLOAD')"))return {rows:[{pending:false}],rowCount:1};
      if(sql.includes('discovery_manual_scan_cells'))return {rows:[{pending:false}],rowCount:1};
      if(sql==='SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL')return {rows:[{}],rowCount:1};
      if(sql.includes('WITH automatic_frontier AS MATERIALIZED'))return {rows:[{pending:true}],rowCount:1};
      return {rows:[],rowCount:null};
    })};
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await expect(new NationalAcquisitionService(pool).pending()).resolves.toBe(true);
    const admission=queries.find(sql=>sql.includes('WITH automatic_frontier AS MATERIALIZED'))!;
    expect(admission).toContain('JOIN rockdev.scanning_acquisition_frontier');
    expect(admission).toContain("active.state IN ('PREVIEW','DOWNLOAD','REGISTER')");
    expect(admission).not.toContain('scanning_acquisition_allowed');
    expect(client.release).toHaveBeenCalledOnce();
  });
});
