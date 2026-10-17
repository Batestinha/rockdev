/** Transport generations change independently of retained receipt envelopes.
 * Never rewrite already queued mutations to migrate them to a new URL. */
export function legacyPathTransport(path:string){
 return /^\/v1\/rockdev\/trails(?:\/|$)/u.test(path)||/^\/v3\/rockdev\/(?:access\/|places\/[^/]+\/access$)/u.test(path)||path==='/v15/rockdev/offline/workspace';
}
export function needsPathEditorUpgrade(value:unknown){
 const pending:unknown[]=[value];let visited=0;
 while(pending.length){if(++visited>200000)return true;const next=pending.pop();if(!next||typeof next!=='object')continue;
  if(Array.isArray(next)){pending.push(...next);continue;}const row=next as Record<string,unknown>;
  if(row.name===null||row.name===''||row.mode==='FREE'&&(row.path!==undefined||row.traversal!==undefined))return true;
  pending.push(...Object.values(row));
 }
 return false;
}
export const pathUpgradeResponse={error:'path_editor_upgrade_required',minimumTrailVersion:2,minimumAccessVersion:4,
 message:'Update RockDev to edit optional names and reusable path sections. Your saved records and queued requests are retained.'};
