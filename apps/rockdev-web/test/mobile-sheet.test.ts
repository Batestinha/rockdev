import {describe,expect,it} from "vitest";
import {nearestSheetDetent,nextSheetDetent,settleSheetDetent,sheetHeight} from "../src/mobile-sheet.js";

describe("mobile workspace sheet", () => {
  it("has only closed, compact-card, and full resting positions", () => {
    expect(sheetHeight("closed", 844)).toBe(0);
    expect(sheetHeight("card", 844)).toBe(128);
    expect(sheetHeight("full", 844)).toBe(788);
  });

  it("snaps to the nearest allowed detent", () => {
    expect(nearestSheetDetent(40, 844, true)).toBe("closed");
    expect(nearestSheetDetent(120, 844, true)).toBe("card");
    expect(nearestSheetDetent(700, 844, true)).toBe("full");
    expect(nearestSheetDetent(120, 844, false)).toBe("closed");
  });

  it("uses a decisive fling to advance exactly one detent", () => {
    expect(nearestSheetDetent(120, 844, true, -0.8)).toBe("full");
    expect(nearestSheetDetent(700, 844, true, 0.8)).toBe("card");
    expect(nextSheetDetent("card", "down", true)).toBe("closed");
    expect(settleSheetDetent("full",788,488,844,true,.8)).toBe("card");
    expect(settleSheetDetent("card",128,0,844,true,.8)).toBe("closed");
    expect(settleSheetDetent("card",128,520,844,true,-.8)).toBe("full");
  });
});
