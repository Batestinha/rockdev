import type {RockdevOfflineQueueEntry} from './offline-storage.js';

const attentionStages=new Set(['FAILED','QUARANTINED','NEEDS_REVIEW']);
export function offlineEntryStage(entry:RockdevOfflineQueueEntry):string|undefined{
  return entry.receipt&&'stage' in entry.receipt?String(entry.receipt.stage):undefined;
}
/** Failed, quarantined or review-blocked device changes, and repeated submission errors without a receipt. */
export function offlineEntryNeedsAttention(entry:RockdevOfflineQueueEntry):boolean{
  const stage=offlineEntryStage(entry);return stage?attentionStages.has(stage):!!entry.error&&entry.attempts>0;
}
