import { describe, expect, it } from "vitest";
import {
  parseUdevProperties,
  validateSmartctlDocument,
} from "../check-geospatial-storage.js";

const limits = {
  maximumReallocated: 8,
  maximumCommandTimeoutRaw: 17_180_131_337,
  maximumAtaErrors: 3,
};

function smartDocument(rawOverrides: Partial<Record<number, number>> = {}) {
  const raw = (id: number, value: number) => ({ id, raw: { value: rawOverrides[id] ?? value } });
  return {
    smartctl: { exit_status: 64 },
    smart_status: { passed: true },
    temperature: { current: 35 },
    ata_smart_attributes: {
      table: [
        raw(5, 8),
        raw(187, 0),
        raw(188, 17_180_131_337),
        raw(197, 0),
        raw(198, 0),
        raw(199, 0),
      ],
    },
    ata_smart_error_log: { extended: { count: 3 } },
    ata_smart_self_test_log: {
      extended: { table: [{ status: { passed: true } }] },
    },
  };
}

describe("geospatial storage preflight", () => {
  it("accepts the reviewed SMART baseline", () => {
    expect(validateSmartctlDocument(smartDocument(), limits)).toEqual({
      temperatureCelsius: 35,
      reallocatedSectors: 8,
      commandTimeoutRaw: 17_180_131_337,
      ataErrorCount: 3,
    });
  });

  it("fails closed when media or transport counters increase", () => {
    expect(() => validateSmartctlDocument(smartDocument({ 5: 9 }), limits))
      .toThrow(/reallocated-sector/u);
    expect(() => validateSmartctlDocument(smartDocument({ 188: 17_180_131_338 }), limits))
      .toThrow(/command-timeout/u);
    expect(() => validateSmartctlDocument(smartDocument({ 197: 1 }), limits))
      .toThrow(/pending-sector/u);
  });

  it("parses udev properties without accepting malformed lines", () => {
    expect(parseUdevProperties("ID_USB_DRIVER=usb-storage\nID_MODEL=Basic\n"))
      .toEqual(new Map([
        ["ID_USB_DRIVER", "usb-storage"],
        ["ID_MODEL", "Basic"],
      ]));
    expect(() => parseUdevProperties("malformed\n")).toThrow();
  });
});
