import { describe, expect, it } from "vitest";
import { canonicalJson, writeCanonicalJson } from "@topomare/rockdev-contracts";

describe("canonicalJson", () => {
  it("sorts object keys recursively without reordering arrays", () => {
    expect(canonicalJson({ z: 1, a: { y: 2, b: 3 }, list: [{ z: 4, a: 5 }] })).toBe(
      '{"a":{"b":3,"y":2},"list":[{"a":5,"z":4}],"z":1}',
    );
  });

  it("orders Unicode keys by Unicode scalar value without consulting the host locale", () => {
    expect(canonicalJson({ "ä": 1, z: 2, "é": 3, "é": 4 })).toBe(
      '{"é":4,"z":2,"ä":1,"é":3}',
    );
  });
  it("streams the same UTF-8 bytes through chunk boundaries and supplementary characters", () => {
    const row = { "\u{10000}": "-\n", "\ue000": "雪🏔", z: [undefined, -0, 1e-7, 1e21],
      omitted: {toJSON: () => undefined} };
    const expectedRow = '{"z":[null,0,0.0000001,1000000000000000000000],"\ue000":"雪🏔","\u{10000}":"-\\n"}';
    const rows = Array(1500).fill(row);
    const expected = "[" + Array(rows.length).fill(expectedRow).join(",") + "]";
    const chunks: Buffer[] = [];
    writeCanonicalJson(rows, chunk => chunks.push(Buffer.from(chunk)));
    expect(chunks.length).toBeGreaterThan(1);
    expect(Buffer.concat(chunks).toString()).toBe(expected);
    expect(canonicalJson(rows)).toBe(expected);
  });

  it("retains omission, toJSON and invalid input behavior", () => {
    expect(canonicalJson({keep: new Date("2026-01-01T00:00:00Z"), skip: undefined, list: [Symbol(), () => 2]}))
      .toBe('{"keep":"2026-01-01T00:00:00.000Z","list":[null,null]}');
    for (const invalid of [Infinity, {bad: "\ud800"}, {bad: 1n}, undefined]) {
      expect(() => writeCanonicalJson(invalid, () => {})).toThrow(TypeError);
    }
  });
});
