import {Typography} from 'antd';
import {candidateGroupPresentation} from './presentation-registry.js';
import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {humanPotentialBadge,machineCandidateBadge} from './MapVectorSymbol.js';
import {placeArtworkPresentation} from './place-artwork.js';
import {useLanguage} from './language.js';
export function MapBehaviorKey(){
  const {t}=useLanguage();
  return <>
    <details><summary>{t('Candidate evidence groups')}</summary>
      {Object.values(candidateGroupPresentation).map(group=><div className="legend-candidate-group" role="group" aria-label={t(group.label)} key={group.label}>
        <Typography.Text className="legend-heading">{t(group.label)}</Typography.Text>
        {group.artworks.map(artwork=><span className="legend-row" key={artwork}><PlaceArtworkSymbol artwork={artwork} badge={machineCandidateBadge}/>{t(placeArtworkPresentation[artwork].label)}</span>)}
        <Typography.Text type="secondary">{t(group.description)}</Typography.Text>
      </div>)}
    </details>
    <details><summary>{t('Search areas')}</summary>
      <p>{t('Candidate search areas show the terrain they were proposed from: rock clusters, rockfall receiving slopes or exposed bedrock.')}</p>
      <p><span className="legend-row"><PlaceArtworkSymbol artwork="MANUAL_SEARCH_AREA" badge={humanPotentialBadge}/>{t(placeArtworkPresentation.MANUAL_SEARCH_AREA.label)}</span>
        {t('A boulder under a magnifying glass marks a search area someone drew by hand. It is not a candidate.')}</p>
      <p>{t('Boulders people find inside a search area raise its ranking.')}</p>
    </details>
    <details><summary>{t('Container marker behavior')}</summary>
      <p>{t('S, A and R identify sectors, areas and regions. Their badge is derived from child lifecycles and shows Early or Advanced.')}</p>
      <p>{t('Opening a container reveals its immediate children. Neighboring containers remain available at each level, using the configured region, area and sector colors. Selecting a boulder keeps its container context.')}</p>
      <p>{t('Without an open selection, zoom controls the visible hierarchy level. Object, stage and characteristic filters always apply.')}</p>
    </details>
  </>;
}
