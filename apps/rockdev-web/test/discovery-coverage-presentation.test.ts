import { describe, expect, it } from "vitest";
import { discoveryViewportSummary } from "../src/discovery-coverage-presentation.js";

describe("discovery coverage claims", () => {
  it("does not call completed acquisition without scan jobs a surveyed area", () => {
    const summary = discoveryViewportSummary({ state: "PROCESSED", total: 0, completed: 0, acquisitionTotal: 3, acquisitionCompleted: 3 });
    expect(summary.title).toBe("No discovery scans registered in this view");
    expect(summary.detail).toContain("including areas without source coverage");
    expect(summary.detail).toContain("not yet registered");
  });
  it("reports source-job counts without claiming unique cells or full viewport coverage", () => {
    const summary = discoveryViewportSummary({ state: "PROCESSED", total: 2, completed: 2, acquisitionTotal: 0, acquisitionCompleted: 0 });
    expect(summary.detail).toContain("2 of 2 registered scan jobs");
    expect(summary.detail).toContain("not every location in this view");
    expect(summary.detail).not.toContain("cells");
  });
  it("distinguishes lack of discovery input from absence of boulders", () => {
    const summary = discoveryViewportSummary({ state: "UNCONFIGURED", total: 0, completed: 0, acquisitionTotal: 0, acquisitionCompleted: 0 });
    expect(summary.detail).toContain("do not mean there are no boulders");
    expect(discoveryViewportSummary(null).title).toContain("Zoom in");
  });
});
