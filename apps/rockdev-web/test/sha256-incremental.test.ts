import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { IncrementalSha256 } from "../src/sha256-incremental.js";

describe("incremental portable-file SHA-256", () => {
  it("matches the standard digest across arbitrary chunk boundaries", () => {
    const bytes = new TextEncoder().encode("Arrábida portable imagery ".repeat(10_000));
    const digest = new IncrementalSha256();
    for (let offset = 0; offset < bytes.length; offset += 997) {
      digest.update(bytes.subarray(offset, Math.min(bytes.length, offset + 997)));
    }
    expect(digest.digestHex()).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("handles the empty SHA-256 vector", () => {
    expect(new IncrementalSha256().digestHex())
      .toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
