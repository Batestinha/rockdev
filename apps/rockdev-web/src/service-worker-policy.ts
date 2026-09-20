export const ROCKDEV_NAVIGATION_FALLBACK_DENYLIST = [
  /^\/drawpile-auth(?:[/?]|$)/u,
  /^\/api(?:[/?]|$)/u,
  /^\/platform-api(?:[/?]|$)/u,
  /^\/internal(?:[/?]|$)/u,
  /^\/maps(?:[/?]|$)/u,
];

export const ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS = [
  /^\/platform-api\/v1\/applications\/rockdev\/provider-credentials\/dgt-cdd(?:[/?]|$)/u,
  /^\/api\/v1\/rockdev\/dgt-acquisition(?:[/?]|$)/u,
];
