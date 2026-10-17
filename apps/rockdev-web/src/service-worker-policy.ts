export const ROCKDEV_NAVIGATION_FALLBACK_DENYLIST = [
  /^\/drawpile-auth(?:[/?]|$)/u,
  /^\/api(?:[/?]|$)/u,
  /^\/platform-api(?:[/?]|$)/u,
  /^\/internal(?:[/?]|$)/u,
  /^\/maps(?:[/?]|$)/u,
  /^\/google-3d-frame\.html(?:[?]|$)/u,
];

export const ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS = [
  /^\/api\/v1\/rockdev\/(?:catalog-scouting-context|scanner-detectors|scanner-benchmarks)(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/(?:places\/[^/]+\/reviewed-facts|reviewed-facts)(?:[/?]|$)/u,
  /^\/platform-api\/v1\/integrations\/rockdev\/reviewed-delivery-authorizations(?:[/?]|$)/u,
  /^\/platform-api\/v1\/applications\/rockdev\/provider-accounts(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/maps\/google-3d(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/maps\/cesium-3d(?:[/?]|$)/u,
  /^\/platform-api\/v1\/applications\/rockdev\/provider-credentials\/dgt-cdd(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/dgt-acquisition(?:[/?]|$)/u,
];
