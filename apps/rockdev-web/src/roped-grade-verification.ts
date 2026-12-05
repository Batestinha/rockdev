import {VerificationSchema,fieldVerification} from '@topomare/rockexplorer/climbing/unverified';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';

/** Full owner view or its read-only browse/offline projection; not a grade-string inference. */
export function ropedGradeVerification(item:Pick<ClimbingExplorerItem,'view'|'details'>|undefined){
  return fieldVerification({verification:(item?.view?item.view.record.verification:VerificationSchema.safeParse(item?.details.verification).data)},'grade');
}
