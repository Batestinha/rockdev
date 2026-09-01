/// <reference lib="webworker" />
import { IncrementalSha256 } from "./sha256-incremental.js";

interface HashRequest { file: File }

self.onmessage = async (event: MessageEvent<HashRequest>) => {
  try {
    const file = event.data.file;
    if (!(file instanceof File) || file.size < 127 || file.size > 8 * 1_073_741_824) {
      throw new Error("Portable PMTiles file is outside the 8 GiB bound");
    }
    const hash = new IncrementalSha256();
    const reader = file.stream().getReader();
    let completed = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      completed += part.value.byteLength;
      hash.update(part.value);
      self.postMessage({ type: "PROGRESS", completed, total: file.size });
    }
    self.postMessage({ type: "COMPLETE", sha256: hash.digestHex(), byteSize: completed });
  } catch (error) {
    self.postMessage({
      type: "ERROR",
      message: error instanceof Error ? error.message : "Portable file verification failed",
    });
  }
};
