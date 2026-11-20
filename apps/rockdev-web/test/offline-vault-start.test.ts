import {afterEach,describe,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {z} from 'zod';

// The real V16 contract needs a whole national workspace; this checks the verification around it.
vi.mock('@topomare/rockdev-contracts',async original=>{
  const actual=await original<typeof import('@topomare/rockdev-contracts')>();
  return {...actual,RockdevOfflineWorkspaceManifestV16Schema:z.object({schemaVersion:z.literal(16),places:z.array(z.string()),
    snapshot:z.object({snapshotId:z.string(),accountId:z.string(),stateSha256:z.string()})}).strict()};
});
const {canonicalJson}=await import('@topomare/rockdev-contracts');
const {verifyOfflineWorkspaceV16,OFFLINE_WORKSPACE_INTEGRITY_MESSAGE}=await import('../src/offline-workspace-verify.js');
const {ServerContractError}=await import('../src/server-contract.js');
const {afterFirstMapIdle,markFirstMapIdle,resetFirstMapIdle}=await import('../src/first-map-idle.js');

const manifest=(places:string[],digestOf=places)=>({schemaVersion:16,places,snapshot:{snapshotId:'s',accountId:'a',
  stateSha256:createHash('sha256').update(canonicalJson({schemaVersion:16,places:digestOf})).digest('hex')}});

describe('saved workspace verification (runs in offline-workspace-worker.ts, 11-20)',()=>{
  it('accepts a workspace whose state matches its snapshot digest',()=>{
    expect((verifyOfflineWorkspaceV16(manifest(['b','a'])) as unknown as {places:string[]}).places).toEqual(['b','a']);
  });
  it('refuses a workspace whose state does not match its digest',()=>{
    expect(()=>verifyOfflineWorkspaceV16(manifest(['a'],['changed']))).toThrow(OFFLINE_WORKSPACE_INTEGRITY_MESSAGE);
  });
  it('refuses a workspace outside its contract with the typed contract error',()=>{
    expect(()=>verifyOfflineWorkspaceV16({...manifest(['a']),extra:true})).toThrow(ServerContractError);
  });
});

describe('automatic vault download start (11-20)',()=>{
  afterEach(()=>{vi.useRealTimers();resetFirstMapIdle();});
  it('waits for the first map idle',async()=>{
    vi.useFakeTimers();let started=false;
    const wait=afterFirstMapIdle(60_000).then(()=>{started=true;});
    await vi.advanceTimersByTimeAsync(5_000);expect(started).toBe(false);
    markFirstMapIdle();await wait;expect(started).toBe(true);
  });
  it('starts after the maximum wait when no map draws',async()=>{
    vi.useFakeTimers();let started=false;
    const wait=afterFirstMapIdle(60_000).then(()=>{started=true;});
    await vi.advanceTimersByTimeAsync(59_000);expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);await wait;expect(started).toBe(true);
  });
  it('starts at once when a map already drew',async()=>{
    markFirstMapIdle();await expect(afterFirstMapIdle(60_000)).resolves.toBeUndefined();
  });
});
