import {OUTDOOR_ROAD_COLORS} from '@topomare/rockdev-contracts';
import type {ExpressionSpecification} from 'maplibre-gl';

// Context and detailed OSM geometry use one scale, including at the edge of
// coverage and in saved packs containing only the older context archive.
export function mapWayWidth(highway:ExpressionSpecification,casing=false):ExpressionSpecification {
  const scale:ExpressionSpecification=['match',highway,
    ['motorway','motorway_link','trunk','trunk_link','primary','primary_link'],1.6,
    ['secondary','secondary_link','tertiary','tertiary_link'],1.4,'track',1.2,1];
  return ['interpolate',['linear'],['zoom'],
    ...[[6,.75,.6],[8,.95,.7],[12,1.7,1.1],[14,2.5,1.4],[18,5,1.8]].flatMap(([zoom,width,edge])=>
      [zoom,['+',['*',width,scale],casing?edge:0]])] as ExpressionSpecification;
}

export function mapRoadColor(highway:ExpressionSpecification):ExpressionSpecification {
  return ['match',highway,...Object.entries(OUTDOOR_ROAD_COLORS).filter(([kind])=>kind!=='other')
    .flatMap(([kind,color])=>[[kind,kind+'_link'],color]),OUTDOOR_ROAD_COLORS.other] as ExpressionSpecification;
}
