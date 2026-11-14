import {ContainerLegendHelp,LegendHelp,OPPORTUNITY_LEGEND_HELP,SEARCH_AREA_LEGEND_HELP,useExplorerLanguage} from '@topomare/rockexplorer';
export {OPPORTUNITY_LEGEND_HELP as OPPORTUNITY_MARK_TEXT} from '@topomare/rockexplorer';
export function CandidateEvidenceKey(){
  const {t}=useExplorerLanguage();
  return <span className="legend-label-help">{t('Opportunity types')}<LegendHelp label={t('Opportunity types')}>{t(OPPORTUNITY_LEGEND_HELP)}</LegendHelp></span>;
}
export function SearchAreasKey(){
  const {t}=useExplorerLanguage();
  return <span className="legend-label-help">{t('How search areas work')}<LegendHelp label={t('How search areas work')}>{t(SEARCH_AREA_LEGEND_HELP)}</LegendHelp></span>;
}
export const ContainerBehaviorKey=ContainerLegendHelp;
export function MapBehaviorKey(){return <><CandidateEvidenceKey/><SearchAreasKey/><ContainerBehaviorKey/></>;}
