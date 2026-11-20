import {describe,expect,it} from 'vitest';
import {handleVaultRequest} from '../src/offline-vault-worker-core.js';
import {decodeSavedSnapshot,encodeSavedSnapshot} from '../src/offline-storage.js';

const id='00000000-0000-4000-8000-000000000001';
// The valid round trip is in offline-storage.test.ts (it has the workspace fixtures); here: refusals match the page.
const key=()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']);

describe('offline vault worker (11-20: the saved snapshot off the main thread)',()=>{
  it('refuses to seal a snapshot that fails validation, as the page does',async()=>{
    const {response}=await handleVaultRequest({id:1,op:'seal',key:await key(),snapshot:{identity:{id,displayName:'T'},workspace:{schemaVersion:99}}});
    expect(response.ok).toBe(false);
    expect(()=>encodeSavedSnapshot({identity:{id,displayName:'T'},workspace:{schemaVersion:99}})).toThrow();
  });
  it('refuses a retired saved format and a different key, as the page does',async()=>{
    const workspaceKey=await key(),iv=crypto.getRandomValues(new Uint8Array(12));
    const plaintext=new TextEncoder().encode(JSON.stringify({workspace:{schemaVersion:10}}));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},workspaceKey,plaintext);
    const opened=await handleVaultRequest({id:2,op:'open',key:workspaceKey,iv:iv.buffer,ciphertext});
    expect(opened.response.ok).toBe(false);
    expect(()=>decodeSavedSnapshot(plaintext.buffer)).toThrow(/retired/);
    const wrong=await handleVaultRequest({id:3,op:'open',key:await key(),iv:iv.buffer,ciphertext});
    expect(wrong.response).toMatchObject({id:3,ok:false});
  });
});
