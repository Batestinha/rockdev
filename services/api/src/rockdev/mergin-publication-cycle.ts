export type MerginPublicationSource = "FIELD_PROJECTION" | "OFFLINE_BATCH" | "PLACE_COMMAND";
interface Publisher {
  source: MerginPublicationSource;
  runOnce(): Promise<{ status: string }>;
}

/** Rotate after each attempt, including retries and exceptions, so one queue cannot monopolize the worker. */
export class MerginPublicationCycle {
  private next = 0;
  constructor(private readonly publishers: readonly Publisher[]) {
    if (publishers.length < 1 || publishers.length > 3 || new Set(publishers.map(p => p.source)).size !== publishers.length) {
      throw new Error("Invalid native publication queues");
    }
  }
  async runOnce() {
    for (let tried = 0; tried < this.publishers.length; tried++) {
      const publisher = this.publishers[this.next]!;
      this.next = (this.next + 1) % this.publishers.length;
      const result = await publisher.runOnce();
      if (result.status !== "IDLE") return { source: publisher.source, result };
    }
    return null;
  }
}
