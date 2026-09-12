/** Shared editor/search steps. Algorithm and reason thresholds are not tunable. */
export interface RockdevDetectorParameter {
  path: string; min: number; max: number; step: number; nullable?: true;
}
export const CLIFF_TOE_APRON_V1_PARAMETERS: readonly RockdevDetectorParameter[] = [
  { path: "analysisResolutionMetres", min: 1, max: 8, step: 0.5 },
  { path: "minimumCandidateSeparationMetres", min: 4, max: 100, step: 1 },
  { path: "maximumCandidates", min: 1, max: 10_000, step: 1 },
  { path: "sourceFace.minimumSlopeDegrees", min: 15, max: 75, step: 0.5 },
  { path: "sourceFace.minimumAbsoluteCurvaturePerMetre", min: 0, max: 5, step: 0.05 },
  { path: "sourceFace.minimumConnectedAreaSquareMetres", min: 4, max: 10_000, step: 1 },
  { path: "sourceFace.seedSpacingMetres", min: 4, max: 100, step: 1 },
  { path: "sourceFace.slopeSaturationDegrees", min: 15, max: 90, step: 1 },
  { path: "sourceFace.curvatureSaturationPerMetre", min: 0.01, max: 10, step: 0.05 },
  { path: "descent.minimumTraceMetres", min: 0, max: 500, step: 1 },
  { path: "descent.maximumTraceMetres", min: 0, max: 500, step: 1 },
  { path: "descent.minimumVerticalDropMetres", min: 0, max: 100, step: 1 },
  { path: "descent.corridorHalfWidthMetres", min: 2, max: 50, step: 1 },
  { path: "descent.dropSaturationMetres", min: 0.01, max: 200, step: 0.5 },
  { path: "landing.maximumMeanSlopeDegrees", min: 0, max: 45, step: 1 },
  { path: "landing.minimumRoughnessMetres", min: 0, max: 5, step: 0.05 },
  { path: "landing.minimumLocalReliefMetres", min: 0, max: 20, step: 0.05 },
  { path: "landing.patchRadiusMetres", min: 2, max: 32, step: 1 },
  { path: "landing.minimumQualifyingFraction", min: 0.1, max: 1, step: 0.05 },
  { path: "landing.slopeSaturationDegrees", min: 0, max: 45, step: 1 },
  { path: "landing.roughnessSaturationMetres", min: 0.01, max: 10, step: 0.05 },
  { path: "landing.reliefSaturationMetres", min: 0.01, max: 40, step: 0.05 },
  { path: "access.fullScoreThroughMetres", min: 0, max: 20_000, step: 1 },
  { path: "access.zeroScoreAtMetres", min: 0, max: 20_000, step: 1 },
  { path: "access.hardMaximumMetres", min: 0, max: 50_000, step: 1, nullable: true },
  ...["sourceSlope", "sourceCurvature", "verticalDrop", "landingGentleness", "landingRoughness", "landingRelief", "access"]
    .map(key => ({ path: `weights.${key}`, min: 0, max: 100, step: 1 })),
  { path: "acceptanceScore", min: 0, max: 1, step: 0.01 },
];
