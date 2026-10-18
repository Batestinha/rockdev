import type {OsmLease} from '../platform-osm.js';

export function publishingAccount(lease: OsmLease) {
  return lease.accountMode === 'SHARED'
    ? {publishingAccount: {mode: 'SHARED' as const, osmUserId: lease.osmUserId}} : {};
}

/** Shared-account recovery retains the original publisher and records the
 * reconciler in the existing immutable events. Legacy uploads keep their
 * original actor/account boundary and are never guessed to be shared. */
export function canReconcileUpload(upload: {publishedBy?: string | undefined;
  publishingAccount?: {mode: 'SHARED'; osmUserId: string} | undefined}, actor: string, lease: OsmLease) {
  return upload.publishingAccount
    ? lease.accountMode === 'SHARED' && upload.publishingAccount.osmUserId === lease.osmUserId
    : !lease.accountMode && upload.publishedBy === actor;
}
