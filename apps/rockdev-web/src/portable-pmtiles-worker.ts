/// <reference lib="webworker" />
import { IncrementalSha256 } from "./sha256-incremental.js";

interface HashRequest { blob: Blob; maximumBytes: number }

self.onmessage = async (event: MessageEvent<HashRequest>) => {
  try {
    const { blob, maximumBytes } = event.data;
    if (!(blob instanceof Blob) || !Number.isSafeInteger(maximumBytes) || maximumBytes < 127 ||
        blob.size < 1 || blob.size > maximumBytes) {
      throw new Error("Portable file is outside its declared byte bound");
    }
    const hash = new IncrementalSha256();
    const reader = blob.stream().getReader();
    let completed = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      completed += part.value.byteLength;
      hash.update(part.value);
      self.postMessage({ type: "PROGRESS", completed, total: blob.size });
    }
    self.postMessage({ type: "COMPLETE", sha256: hash.digestHex(), byteSize: completed });
  } catch (error) {
    self.postMessage({
      type: "ERROR",
      message: error instanceof Error ? error.message : "Portable file verification failed",
    });
  }
};
