export class RockdevMapPackError extends Error {
  constructor(
    readonly code: "source_unavailable" | "map_pack_capacity" | "idempotency_conflict" |
      "map_pack_not_found" | "map_pack_not_ready",
    message: string,
  ) { super(message); }
}
