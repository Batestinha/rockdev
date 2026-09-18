import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { candidatesFromMapHits } from "./detector-map-policy.js";
import { DiscoveryCandidateSymbol } from "./DiscoveryCandidateSymbol.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

export interface DiscoveryCandidateChoice {
  ids: string[];
  coordinate: [number, number];
  zoom?: number;
}

export function DiscoveryCandidateChoices({ choice, candidates, onClose, onZoom, onSelect }: {
  choice: DiscoveryCandidateChoice;
  candidates: readonly DiscoveryMapMarker[];
  onClose: () => void;
  onZoom: (coordinate: [number, number], zoom: number) => void;
  onSelect: (candidateId: string) => void;
}) {
  const nearby = candidatesFromMapHits(candidates,
    choice.ids.map(id => ({ properties: { id } })));
  if (!nearby.length) return null;
  return <section className="discovery-map-choices" aria-label="Nearby discovery candidates">
    <div className="discovery-choice-heading"><strong>{nearby.length} nearby candidates</strong>
      <button type="button" aria-label="Close nearby candidates" onClick={onClose}>×</button></div>
    <p>Separate predictions can share a location. Choose one to inspect its evidence.</p>
    {choice.zoom !== undefined ? <button type="button" onClick={() => onZoom(choice.coordinate, choice.zoom!)}>
      Zoom into this group
    </button> : null}
    <ul>{nearby.map((candidate, index) => <li key={candidate.candidateId}>
      <button type="button" aria-label={`Inspect ${candidatePresentation[candidate.candidateKind].label} ${index + 1}`}
        onClick={() => onSelect(candidate.candidateId)}>
        <DiscoveryCandidateSymbol kind={candidate.candidateKind} status={candidate.status}/>
        <span><strong>{candidatePresentation[candidate.candidateKind].label}</strong>
          <small>{candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label}</small>
          <small>{candidateStatusPresentation[candidate.status].label} · Rank {candidate.score.toFixed(2)}</small>
          <small>{candidate.location.coordinates[1].toFixed(6)}, {candidate.location.coordinates[0].toFixed(6)}</small></span>
      </button>
    </li>)}</ul>
  </section>;
}
