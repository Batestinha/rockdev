/** Changes to inference policy issue new immutable scans of registered cells. */
export const discoveryScanConfiguration = {
  minimumBoulderHeightMetres: 2, maximumBoulderHeightMetres: 10,
  minimumLowCliffHeightMetres: 2, maximumLowCliffHeightMetres: 10,
  minimumRockfallSourceHeightExclusiveMetres: 20,
  minimumFaceSlopeDegrees: 45, baseMaximumMeanSlopeDegrees: 10, baseMaximumP90SlopeDegrees: 15,
  baseMaximumStepMetres: .5, baseAlongMetres: 3, baseOutwardMetres: 3,
  visualWindowPixels: 256, visualWindowOverlapPixels: 128,
  policyVersion: "discovery-v5.8", bootstrapPolicy: "aerial-rock-v2", objectExtentPolicy: "individual-object-extent-v1",
} as const;

/** Geometry receipts must identify the connected-base implementation. */
export const discoveryApronPolicy = "connected-gentle-base-v1";
