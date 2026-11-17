/** Account-scoped, device-encrypted registry of unfinished task drafts that have no other durable home. */
const DATABASE="topomare-rockdev-workspace-drafts-v1";
const MAX_DRAFT_BYTES=256*1024,MAX_DRAFTS_PER_ACTOR=200;

export type DraftTaskKind='PLACE_CREATE'|'POSITION'|'BOUNDARY'|'APPROACH'|'TRAIL'|'OSM_POINT'|'PHOTO'|'PROBLEM';
/** Where a draft resumes: workspace URL parameters plus the owning task. */
export interface DraftResume {panel:'paths'|'discovery'|'offline'|'work'|'osm'|null;place?:string;tab?:'overview'|'climbing'|'access'|'history'|'sources'|'media'|'sync'|'rockdb';
  pathView?:'trails'|'approaches'|'parking'|'osm';photo?:string;problem?:string;trail?:string}
export interface DraftDescriptor<T=unknown> {
  id:string;actorId:string;kind:DraftTaskKind;title:string;updatedAt:string;resume:DraftResume;
  /** Only drafts held by this registry carry their payload; live editor drafts are listed without one. */
  payload?:T;
}
interface EncryptedRecord {id:string;actorId:string;updatedAt:string;iv:ArrayBuffer;ciphertext:ArrayBuffer}

function request<T>(value:IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{value.onsuccess=()=>resolve(value.result);value.onerror=()=>reject(value.error??new Error('Browser storage request failed'));});
}
function finished(transaction:IDBTransaction):Promise<void>{
  return new Promise((resolve,reject)=>{transaction.oncomplete=()=>resolve();
    transaction.onabort=()=>reject(transaction.error??new Error('Browser storage transaction aborted'));
    transaction.onerror=()=>reject(transaction.error??new Error('Browser storage transaction failed'));});
}
const recordId=(actorId:string,id:string)=>`${actorId}:${id}`;

let databasePromise:Promise<IDBDatabase>|undefined;
function database():Promise<IDBDatabase>{
  databasePromise??=new Promise<IDBDatabase>((resolve,reject)=>{
    const opening=indexedDB.open(DATABASE,1);
    opening.onupgradeneeded=()=>{const db=opening.result;db.createObjectStore('keys');
      db.createObjectStore('drafts',{keyPath:'id'}).createIndex('actor','actorId');};
    opening.onsuccess=()=>resolve(opening.result);
    opening.onerror=()=>reject(opening.error??new Error('Could not open browser storage'));
    opening.onblocked=()=>reject(new Error('Another Rockdev tab is blocking draft storage'));
  }).catch(error=>{databasePromise=undefined;throw error;});
  return databasePromise;
}
let keyPromise:Promise<CryptoKey>|undefined;
function deviceKey(db:IDBDatabase):Promise<CryptoKey>{
  keyPromise??=(async()=>{
    const existing=await request(db.transaction('keys').objectStore('keys').get('device')) as CryptoKey|undefined;
    if(existing)return existing;
    const generated=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']) as CryptoKey;
    const transaction=db.transaction('keys','readwrite',{durability:'strict'}),store=transaction.objectStore('keys');
    const winner=await request(store.get('device')) as CryptoKey|undefined;
    if(!winner)store.put(generated,'device');
    await finished(transaction);return winner??generated;
  })().catch(error=>{keyPromise=undefined;throw error;});
  return keyPromise;
}

const listeners=new Set<()=>void>();
/** Notifies same-tab subscribers; other tabs observe changes on their next list. */
export function subscribeWorkspaceDrafts(listener:()=>void):()=>void{listeners.add(listener);return()=>{listeners.delete(listener);};}
const changed=()=>{for(const listener of listeners)listener();};

const writes=new Map<string,Promise<unknown>>();
function ordered<T>(id:string,action:()=>Promise<T>):Promise<T>{
  const result=(writes.get(id)??Promise.resolve()).catch(()=>undefined).then(action);writes.set(id,result);
  void result.finally(()=>{if(writes.get(id)===result)writes.delete(id);}).catch(()=>undefined);return result;
}

/** Resolves only after the browser commits the encrypted draft. */
export function saveWorkspaceDraft<T>(draft:DraftDescriptor<T>):Promise<void>{
  const id=recordId(draft.actorId,draft.id);
  return ordered(id,async()=>{
    const db=await database(),key=await deviceKey(db);
    const plaintext=new TextEncoder().encode(JSON.stringify(draft));
    if(plaintext.byteLength>MAX_DRAFT_BYTES)throw new Error('This draft is too large for protected browser storage');
    const count=await request(db.transaction('drafts').objectStore('drafts').index('actor').count(draft.actorId));
    const exists=await request(db.transaction('drafts').objectStore('drafts').getKey(id));
    if(!exists&&count>=MAX_DRAFTS_PER_ACTOR)throw new Error('Too many unfinished drafts on this device. Finish or discard some in My work.');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(id)},key,plaintext);
    const transaction=db.transaction('drafts','readwrite',{durability:'strict'});
    transaction.objectStore('drafts').put({id,actorId:draft.actorId,updatedAt:draft.updatedAt,iv:iv.buffer,ciphertext} satisfies EncryptedRecord);
    await finished(transaction);changed();
  });
}

async function decrypt(db:IDBDatabase,record:EncryptedRecord):Promise<DraftDescriptor>{
  const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv),additionalData:new TextEncoder().encode(record.id)},
    await deviceKey(db),record.ciphertext);
  const draft=JSON.parse(new TextDecoder().decode(plaintext)) as DraftDescriptor;
  if(!draft||draft.actorId!==record.actorId||recordId(draft.actorId,draft.id)!==record.id)throw new Error('The saved Rockdev draft is damaged; it has been retained for recovery');
  return draft;
}

export async function readWorkspaceDraft<T>(actorId:string,id:string):Promise<DraftDescriptor<T>|undefined>{
  const key=recordId(actorId,id);await writes.get(key)?.catch(()=>undefined);
  const db=await database(),record=await request(db.transaction('drafts').objectStore('drafts').get(key)) as EncryptedRecord|undefined;
  return record?await decrypt(db,record) as DraftDescriptor<T>:undefined;
}

/** Newest first. Damaged records are reported, never deleted. */
export async function listWorkspaceDrafts(actorId:string):Promise<{drafts:DraftDescriptor[];damaged:number}>{
  const db=await database();
  const records=await request(db.transaction('drafts').objectStore('drafts').index('actor').getAll(actorId,MAX_DRAFTS_PER_ACTOR)) as EncryptedRecord[];
  const drafts:DraftDescriptor[]=[];let damaged=0;
  for(const record of records){try{drafts.push(await decrypt(db,record));}catch{damaged++;}}
  return {drafts:drafts.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),damaged};
}

/** Explicit discard or successful completion. */
export function discardWorkspaceDraft(actorId:string,id:string):Promise<void>{
  const key=recordId(actorId,id);
  return ordered(key,async()=>{const db=await database(),transaction=db.transaction('drafts','readwrite',{durability:'strict'});
    transaction.objectStore('drafts').delete(key);await finished(transaction);changed();});
}
