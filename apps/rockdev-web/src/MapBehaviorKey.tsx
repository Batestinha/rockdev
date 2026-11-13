import {Typography} from 'antd';
import {candidateGroupPresentation} from './presentation-registry.js';
import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {placeArtworkPresentation} from './place-artwork.js';
import {useLanguage} from './language.js';
/** How the legend explains an opportunity's mark. */
export const OPPORTUNITY_MARK_TEXT='An amber outline marks an opportunity: a suggestion from a machine or map source that nobody has reviewed yet. Nearby opportunities share one amber-ringed count with the ? badge, apart from search areas; zoom in to see individual markers.';
export function CandidateEvidenceKey(){
  const {t}=useLanguage();
  return <details><summary>{t('Opportunity types')}</summary>
      {Object.values(candidateGroupPresentation).map(group=><div className="legend-candidate-group" role="group" aria-label={t(group.label)} key={group.label}>
        <Typography.Text className="legend-heading">{t(group.label)}</Typography.Text>
        {group.artworks.map(artwork=><span className="legend-row" key={artwork}><PlaceArtworkSymbol artwork={artwork}/>{t(placeArtworkPresentation[artwork].label)}</span>)}
        <Typography.Text type="secondary">{t(group.description)}</Typography.Text>
      </div>)}
    </details>;
}
export function SearchAreasKey(){
  const {t}=useLanguage();
  return <details><summary>{t('How search areas work')}</summary>
      <p>{t('A magnifying glass marks a place someone chose to search. What is in its glass is what they are looking for. Search areas carry no lifecycle badge.')}</p>
      <p><span className="legend-row"><PlaceArtworkSymbol artwork="BOULDER_SEARCH_AREA" searchState="SEARCHED"/>{t('Searched, nothing found')}</span></p>
      <p>{t('Nearby search areas share one plain magnifying glass holding their count, whether they search for boulders or cliffs. They never group with opportunities.')}</p>
      <p>{t('Boulders people find inside a search area raise its ranking.')}</p>
    </details>;
}
export function ContainerBehaviorKey(){
  const {t}=useLanguage();
  return <details><summary>{t('Container marker behavior')}</summary>
      <p>{t('S, A and R identify sectors, areas and regions. Their badge is derived from child lifecycles and shows Early or Advanced.')}</p>
      <p>{t('Opening a container reveals its immediate children. Neighboring containers remain available at each level, using the configured region, area and sector colors. Selecting a boulder keeps its container context.')}</p>
      <p>{t('Without an open selection, zoom controls the visible hierarchy level. Object, stage and characteristic filters always apply.')}</p>
    </details>;
}
export function MapBehaviorKey(){return <><CandidateEvidenceKey/><SearchAreasKey/><ContainerBehaviorKey/></>;}
