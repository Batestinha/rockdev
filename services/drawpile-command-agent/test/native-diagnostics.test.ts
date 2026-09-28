import { describe, expect, it } from "vitest";
import { nativeContractInvariants } from "../src/native-diagnostics.js";

describe("native contract diagnostic boundary", () => {
  it("retains only exact invariant names while discarding connection and credential output", () => {
    const diagnostics = Buffer.from("Connecting to https://user:private-password@example.test/?cap=private-capability\n" +
      "Topomare session contract mismatch: route layer invariant\n" +
      "Topomare session contract mismatch: private-password\n" +
      "Topomare session contract mismatch: PHOTO ACL\r\n" +
      "Topomare session contract mismatch: route layer invariant\n" +
      "Bearer private-service-token\n");
    expect(nativeContractInvariants(diagnostics)).toEqual(["route_layer_invariant", "PHOTO_ACL"]);
  });

  it("rejects invalid UTF-8 and altered or embedded diagnostic lines", () => {
    expect(nativeContractInvariants(Uint8Array.of(255))).toEqual([]);
    expect(nativeContractInvariants(Buffer.from("remote: Topomare session contract mismatch: PHOTO pixels\n" +
      "Topomare session contract mismatch: PHOTO pixels private-capability\n"))).toEqual([]);
  });
});
