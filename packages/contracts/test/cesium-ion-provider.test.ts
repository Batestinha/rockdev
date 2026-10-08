import {describe,it,expect} from 'vitest';
import {ProviderCredentialSchema,ProviderCredentialGrantRequestSchema,ProviderCredentialLeaseRequestSchema,
  ProviderAccountListSchema,MAX_PROVIDER_ACCOUNTS,orderedProviderAccounts} from '../src/rockdev-provider-accounts.js';
const id='00000000-0000-4000-8000-000000000001';
describe('Cesium ion provider boundary',()=>{
  it('accepts only bounded tokens and never Google fields',()=>{
    expect(ProviderCredentialSchema.parse({provider:'cesium-ion',accessToken:'test-token-'.repeat(4)}).provider).toBe('cesium-ion');
    for(const accessToken of ['short','x'.repeat(4097),'unsafe token!'])expect(ProviderCredentialSchema.safeParse({provider:'cesium-ion',accessToken}).success).toBe(false);
    expect(ProviderCredentialSchema.safeParse({provider:'cesium-ion',accessToken:'x'.repeat(30),apiKey:'x'.repeat(30)}).success).toBe(false);
  });
  it('binds the provider to its own purpose and worker',()=>{
    const base={schemaVersion:2,requestId:id,requestedTtlSeconds:120};
    for(const provider of ['dgt-cdd','google-maps','cesium-ion']){
      const result=ProviderCredentialGrantRequestSchema.safeParse({...base,provider,purpose:'CESIUM_VIEW'});
      expect(result.success).toBe(provider==='cesium-ion');
    }
    expect(ProviderCredentialGrantRequestSchema.safeParse({...base,provider:'cesium-ion',purpose:'GOOGLE_VIEW'}).success).toBe(false);
    expect(ProviderCredentialGrantRequestSchema.safeParse({...base,provider:'cesium-ion',purpose:'VALIDATE'}).success).toBe(false);
    expect(ProviderCredentialGrantRequestSchema.parse({...base,provider:'cesium-ion',purpose:'VALIDATE',accountId:id}).accountId).toBe(id);
    expect(ProviderCredentialLeaseRequestSchema.parse({schemaVersion:2,requestId:id,grantId:id,accountId:id,
      credentialVersion:1,workerSubject:'rockdev.cesium.renderer'}).workerSubject).toBe('rockdev.cesium.renderer');
  });
  it('retains the 32-account pool and preferred-first stable order',()=>{
    const accounts=Array.from({length:32},(_,i)=>({accountId:`00000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`,
      provider:'cesium-ion',label:'Account '+i,enabled:true,revision:1,credentialVersion:1,
      maskedIdentifier:'ion token',updatedAt:'2026-01-01T00:00:00.000Z',lastValidation:null}));
    const pool=ProviderAccountListSchema.parse({provider:'cesium-ion',revision:1,selectionRevision:1,
      preferredAccountId:accounts[2]!.accountId,accounts});
    expect(MAX_PROVIDER_ACCOUNTS).toBe(32);
    expect(orderedProviderAccounts(pool).slice(0,3).map(a=>a.accountId)).toEqual([accounts[2]!.accountId,accounts[0]!.accountId,accounts[1]!.accountId]);
    expect(orderedProviderAccounts(pool,[accounts[2]!.accountId])[0]!.accountId).toBe(accounts[0]!.accountId);
    expect(ProviderAccountListSchema.safeParse({...pool,accounts:[...accounts,accounts[0]]}).success).toBe(false);
  });
});

