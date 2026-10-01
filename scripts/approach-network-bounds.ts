// National storage includes repeated seam edges and original OSM metadata.
// Registration streams one shard at a time; this does not raise the 16 MiB
// shard or browser search limits.
export const MAX_APPROACH_NETWORK_ARTIFACT_BYTES = 8 * 1024 ** 3;
export const MAX_APPROACH_NETWORK_SHARDS = 20_000;
