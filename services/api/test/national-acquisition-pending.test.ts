import {describe,expect,it,vi} from 'vitest';
import type {DatabasePool} from '../src/database.js';
import type {RockdevDgtAcquisitionService} from '../src/rockdev/dgt-acquisition-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';

describe('national acquisition pending admission',()=>{
  it('uses the bounded frontier before the national manual probe in manual-only mode',async()=>{
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes("cell.state='FAILED'"))return {rows:[{pending:false}],rowCount:1};
      if(sql==='SELECT rockdev.scanning_manual_only() manual_only')return {rows:[{manual_only:true}],rowCount:1};
      if(sql.includes('WITH automatic_frontier AS MATERIALIZED'))return {rows:[{pending:true}],rowCount:1};
      return {rows:[],rowCount:0};
    })};
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;
    await expect(new NationalAcquisitionService(pool).pending()).resolves.toBe(true);
    expect(queries.some(sql=>sql.includes('scanning_acquisition_allowed'))).toBe(false);
    expect(queries.some(sql=>sql.includes('discovery_geographic_control'))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('reduces manual-only admission to the eligible frontier before reading queued cells',async()=>{
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes("cell.state='FAILED'")&&sql.includes('dgt_acquisition_receipts'))return {rows:[{pending:false}],rowCount:1};
      if(sql.includes('discovery_geographic_control'))return {rows:[{plan_id:'10000000-0000-4000-8000-000000000001'}],rowCount:1};
      if(sql.includes("cell.state IN ('PREVIEW','DOWNLOAD','REGISTER')"))return {rows:[],rowCount:0};
      if(sql.includes('discovery_manual_scan_cells'))return {rows:[{pending:false}],rowCount:1};
      if(sql==='SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')return {rows:[{}],rowCount:1};
      if(sql.includes('WITH automatic_frontier AS MATERIALIZED'))return {rows:[{pending:true}],rowCount:1};
      return {rows:[],rowCount:null};
    })};
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await expect(new NationalAcquisitionService(pool).pending()).resolves.toBe(true);
    const admission=queries.find(sql=>sql.includes('WITH automatic_frontier AS MATERIALIZED'))!;
    expect(admission).toContain('JOIN rockdev.scanning_acquisition_frontier');
    expect(admission).toContain('ready_manual_batches AS MATERIALIZED');
    expect(admission).toContain('manual_frontier AS MATERIALIZED');
    expect(admission.match(/scanning_manual_ready\(/g)).toHaveLength(1);
    expect(admission).not.toContain('m.cell_x BETWEEN floor(cell.cell_x');
    expect(admission).toContain("active.state IN ('PREVIEW','DOWNLOAD','REGISTER')");
    expect(admission).not.toContain('scanning_acquisition_allowed');
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('hands an active registration to discovery without evaluating the queued frontier',async()=>{
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes("cell.state='FAILED'")&&sql.includes('dgt_acquisition_receipts'))return {rows:[{pending:false}],rowCount:1};
      if(sql.includes('discovery_geographic_control'))return {rows:[{plan_id:'10000000-0000-4000-8000-000000000001'}],rowCount:1};
      if(sql.includes("cell.state IN ('PREVIEW','DOWNLOAD','REGISTER')"))return {rows:[{state:'REGISTER'}],rowCount:1};
      return {rows:[],rowCount:0};
    })};
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await expect(new NationalAcquisitionService(pool).pending()).resolves.toBe(false);
    expect(queries.some(sql=>sql.includes('WITH automatic_frontier AS MATERIALIZED'))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('wakes the acquisition worker when a failed parent has a late immutable receipt',async()=>{
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes("cell.state='FAILED'")&&sql.includes('dgt_acquisition_receipts'))return {rows:[{pending:true}],rowCount:1};
      return {rows:[],rowCount:0};
    })};
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await expect(new NationalAcquisitionService(pool).pending()).resolves.toBe(true);
    expect(queries.some(sql=>sql.includes('discovery_geographic_control'))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });
});

describe('national acquisition download recovery',()=>{
  it('reconciles a late receipt to registration with retained audit evidence',async()=>{
    const cellId='10000000-0000-4000-8000-000000000001',jobId='10000000-0000-4000-8000-000000000002';
    const queries:string[]=[],events:unknown[][]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string,parameters?:unknown[])=>{
      queries.push(sql);
      if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:true}],rowCount:1};
      if(sql.includes('WITH candidate AS MATERIALIZED'))return {rows:[{id:cellId,job_id:jobId}],rowCount:1};
      if(sql.includes('INSERT INTO rockdev.national_acquisition_events'))events.push(parameters??[]);
      return {rows:[],rowCount:0};
    })};
    const readJob=vi.fn();
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await new NationalAcquisitionService(pool,{readJob} as unknown as RockdevDgtAcquisitionService).advance();

    expect(readJob).not.toHaveBeenCalled();
    expect(queries.some(sql=>sql.includes('INSERT INTO rockdev.national_acquisition_events'))).toBe(true);
    expect(events[0]?.[2]).toBe('LATE_DOWNLOAD_COMPLETION_RECOVERED');
    expect(JSON.parse(String(events[0]?.[3]))).toEqual({jobId});
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('keeps a transiently quarantined provider job attached and recoverable',async()=>{
    const cellId='10000000-0000-4000-8000-000000000003',jobId='10000000-0000-4000-8000-000000000004';
    const queries:string[]=[];
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{
      queries.push(sql);
      if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:true}],rowCount:1};
      if(sql.includes('WITH candidate AS MATERIALIZED'))return {rows:[],rowCount:0};
      if(sql.includes('SELECT cell.*,p.actor_user_id'))return {rows:[{id:cellId,cell_x:0,cell_y:0,state:'DOWNLOAD',preview_id:null,
        acquisition_job_id:jobId,actor_user_id:'10000000-0000-4000-8000-000000000005',attempts:1,manual:false,
        configuration:{maximumQueuedCells:1,maximumDownloadBytes:1024}}],rowCount:1};
      if(sql.includes('SELECT receipt_sha256'))return {rows:[],rowCount:0};
      return {rows:[],rowCount:0};
    })};
    const readJob=vi.fn(async()=>({state:'QUARANTINED'}));
    const pool={connect:vi.fn(async()=>client)} as unknown as DatabasePool;

    await new NationalAcquisitionService(pool,{readJob} as unknown as RockdevDgtAcquisitionService).advance();

    expect(readJob).toHaveBeenCalledOnce();
    expect(queries.some(sql=>sql.includes("SET state='FAILED'"))).toBe(false);
    expect(queries.some(sql=>sql.includes('DOWNLOAD_STOPPED'))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });
});
