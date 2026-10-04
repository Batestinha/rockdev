import {describe,expect,it} from "vitest";
import {nearestSheetDetent,nextSheetDetent,settleSheetDetent,sheetHeight} from "../src/mobile-sheet.js";

describe("mobile workspace sheet", () => {
  it("has only closed, peek, intermediate, and near-full resting positions", () => {
    expect(sheetHeight("closed", 844)).toBe(0);
    expect(sheetHeight("peek", 844)).toBeCloseTo(143.48);
    expect(sheetHeight("intermediate", 844)).toBeCloseTo(658.32);
    expect(sheetHeight("near-full", 844)).toBe(828);
  });

  it("snaps to the nearest allowed detent", () => {
    expect(nearestSheetDetent(40, 844, true)).toBe("closed");
    expect(nearestSheetDetent(140, 844, true)).toBe("peek");
    expect(nearestSheetDetent(620, 844, true)).toBe("intermediate");
    expect(nearestSheetDetent(810, 844, true)).toBe("near-full");
    expect(nearestSheetDetent(140, 844, false)).toBe("closed");
  });

  it("uses a decisive fling to advance exactly one detent", () => {
    expect(nearestSheetDetent(140, 844, true, -0.8)).toBe("intermediate");
    expect(nearestSheetDetent(700, 844, true, 0.8)).toBe("peek");
    expect(nextSheetDetent("peek", "down", true)).toBe("closed");
    expect(settleSheetDetent("near-full",828,528,844,true,.8)).toBe("intermediate");
    expect(settleSheetDetent("peek",143,0,844,true,.8)).toBe("closed");
    expect(settleSheetDetent("intermediate",658,808,844,true,-.8)).toBe("near-full");
  });
});
