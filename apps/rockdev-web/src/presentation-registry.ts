export * from '@topomare/rockexplorer/map/presentation-registry';
import {candidateStatusPresentation,lifecyclePresentation} from '@topomare/rockexplorer/map/presentation-registry';

/** The stage shown beside one candidate. The family is "Opportunities" in legends and filters (user, 2026-11-12);
 * a single unreviewed candidate is "Opportunity". */
export function candidateStageLabel(status:keyof typeof candidateStatusPresentation):string{
  return status==='UNREVIEWED'?'Opportunity':candidateStatusPresentation[status]?.label??status;
}
/** A search area carries no lifecycle stage of its own: it is open, or someone searched it and found nothing. */
export const searchAreaStateLabel=(lifecycle:string)=>lifecycle==='BUSTED'?'Searched, nothing found':'Not searched yet';

/** Reuse the shared stage names in editor controls, filters and saved-change summaries. */
export function developmentStageLabel(stage:string):string{
  return Object.hasOwn(lifecyclePresentation,stage)?lifecyclePresentation[stage as keyof typeof lifecyclePresentation].label:stage.toLowerCase().replaceAll('_',' ');
}
