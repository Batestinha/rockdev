import {useLanguage} from './language.js';
import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import {PlaceSymbol} from './PlaceSymbol.js';
import { candidatesFromMapHits } from "./detector-map-policy.js";
import { DiscoveryCandidateSymbol } from "./DiscoveryCandidateSymbol.js";
import { candidateDisplay, candidateGroupPresentation, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

export interface DiscoveryCandidateChoice {
  ids: string[];
  /** Saved search areas in the same opportunity cluster. */
  placeIds?: string[];
  coordinate: [number, number];
  zoom?: number;
}

export function DiscoveryCandidateChoices({ choice, candidates, places=[], onSelectPlace, onZoom, onSelect }: {
  choice: DiscoveryCandidateChoice;
  candidates: readonly DiscoveryMapMarker[];
  places?:readonly RockdevPlaceV4[];
  onSelectPlace?:(placeId:string)=>void;
  onZoom: (coordinate: [number, number], zoom: number) => void;
  onSelect: (candidateId: string) => void;
}) {
  const {t}=useLanguage();
  const nearby = candidatesFromMapHits(candidates,
    choice.ids.map(id => ({ properties: { id } })));
  const nearbyPlaces=places.filter(place=>choice.placeIds?.includes(place.placeId));
  if (!nearby.length&&!nearbyPlaces.length) return null;
  return <section className="discovery-map-choices" aria-label={t("Opportunities")}>
    <div className="discovery-choice-heading"><strong>{t("{count} opportunities", {count: nearby.length+nearbyPlaces.length})}</strong></div>
    {choice.zoom !== undefined ? <button type="button" onClick={() => onZoom(choice.coordinate, choice.zoom!)}>{t("Zoom into this group")}</button> : null}
    <ul>{nearby.map((candidate, index) => <li key={candidate.candidateId}>
      <button type="button" aria-label={t("Inspect {value1} {value2}", {value1: t(candidateDisplay(candidate).label), value2: index + 1})}
        onClick={() => onSelect(candidate.candidateId)}>
        <DiscoveryCandidateSymbol kind={candidate.candidateKind} areaType={candidate.areaType} status={candidate.status}/>
        <span><strong>{t(candidateDisplay(candidate).label)}</strong>
          <small>{t(candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label)}</small>
          <small>{t("{value1} · Rank {value2}", {value1: candidateStatusPresentation[candidate.status].label, value2: candidate.score.toFixed(2)})}</small>
          <small>{candidate.location.coordinates[1].toFixed(6)}, {candidate.location.coordinates[0].toFixed(6)}</small></span>
      </button>
    </li>)}{nearbyPlaces.map(place=><li key={'place:'+place.placeId}><button type="button" onClick={()=>onSelectPlace?.(place.placeId)}>
      <PlaceSymbol protectionStyle={'protectionStyle' in place?place.protectionStyle:undefined} kind={place.kind} lifecycle={place.lifecycle}/><span>{place.name}</span></button></li>)}</ul>
  </section>;
}
