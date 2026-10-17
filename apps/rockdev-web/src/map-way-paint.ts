import {OUTDOOR_ROAD_COLORS} from '@topomare/rockdev-contracts';
import type {ExpressionSpecification} from 'maplibre-gl';

// Context and detailed OSM geometry use one scale, including at the edge of
// coverage and in saved packs containing only the older context archive.
export {mapWayWidth} from '@topomare/maps-2d';

export function mapRoadColor(highway:ExpressionSpecification):ExpressionSpecification {
  return ['match',highway,...Object.entries(OUTDOOR_ROAD_COLORS).filter(([kind])=>kind!=='other')
    .flatMap(([kind,color])=>[[kind,kind+'_link'],color]),OUTDOOR_ROAD_COLORS.other] as ExpressionSpecification;
}
