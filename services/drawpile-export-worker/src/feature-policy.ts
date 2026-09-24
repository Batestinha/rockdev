const EXACT_FEATURE_TIERS = [0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 0, 2];
const REGION_MOVE_INDEX = 1;

export function applyFeatureTierUpdate(current: readonly unknown[] | undefined, update: unknown): unknown[] {
  if (
    !Array.isArray(update) || update.length !== EXACT_FEATURE_TIERS.length ||
    update.some((tier) => !Number.isInteger(tier) || (tier !== 255 && (tier < 0 || tier > 2)))
  ) {
    throw new Error("feature access update differs from Drawpile protocol");
  }
  // A tier of 255 leaves that feature's previous value unchanged.
  const effective = current ? [...current] : Array<unknown>(update.length).fill(undefined);
  update.forEach((tier, index) => {
    if (tier !== 255) effective[index] = tier;
  });
  return effective;
}

export function hasAllowedFeatureTiers(tiers: unknown): boolean {
  return Array.isArray(tiers) && tiers.length === EXACT_FEATURE_TIERS.length &&
    tiers.every((tier, index) =>
      tier === EXACT_FEATURE_TIERS[index] || (index === REGION_MOVE_INDEX && tier === 2));
}
