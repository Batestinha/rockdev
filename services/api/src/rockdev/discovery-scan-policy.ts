/** Changes to inference policy issue new immutable scans of registered cells. */
export const discoveryScanConfiguration = {
  minimumBoulderHeightMetres: 2, maximumBoulderHeightMetres: 10,
  minimumAttachedBoulderHeightMetres: 2, maximumAttachedBoulderHeightMetres: 10,
  minimumRockfallSourceHeightExclusiveMetres: 20,
  minimumFaceSlopeDegrees: 45, baseMaximumMeanSlopeDegrees: 10, baseMaximumP90SlopeDegrees: 15,
  baseMaximumStepMetres: .5, baseAlongMetres: 3, baseOutwardMetres: 3,
  policyVersion: "discovery-v5.8",
} as const;

/** Geometry receipts must identify the connected-base implementation. */
export const discoveryApronPolicy = "connected-gentle-base-v1";

/** Native proposals identify rocks independently of landing-area suitability. */
export const discoveryPointPolicy = 'point-prominence-faces-v2';
