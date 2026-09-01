export function siteMapContainerClassName(picking: boolean): string {
  return `maplibregl-map site-map${picking ? " site-map--picking" : ""}`;
}

export function siteMapStyleIdentity(
  catalogVersion: string | undefined,
  baseSourceId: string | undefined,
  overlaySourceIds: readonly string[],
): string {
  return [catalogVersion ?? "", baseSourceId ?? "", ...overlaySourceIds].join("\0");
}
