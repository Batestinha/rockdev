import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createReadStream } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { readTextLines } from "../lib/read-text-lines.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

async function fixture(name: string, body: string) {
  const directory = await mkdtemp(join(tmpdir(), "read-text-lines-"));
  directories.push(directory);
  const path = join(directory, name);
  await writeFile(path, body);
  return path;
}

async function readlineLines(path: string) {
  const lines: string[] = [];
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) lines.push(line);
  return lines;
}

describe("pull-based text lines", () => {
  it("matches readline on CR, LF, a missing final newline, and blank lines", async () => {
    const body = "alpha\r\n\nbeta\r\ngamma";
    const path = await fixture("mixed.txt", body);
    const lines = [];
    for await (const line of readTextLines(path)) lines.push(line);
    expect(lines).toEqual(await readlineLines(path));
    expect(lines).toEqual(["alpha", "", "beta", "gamma"]);
  });

  it("does not add a blank line when the file ends with a newline", async () => {
    const path = await fixture("final-newline.txt", "one\ntwo\n");
    const lines = [];
    for await (const line of readTextLines(path)) lines.push(line);
    expect(lines).toEqual(["one", "two"]);
    const digest = createHash("sha256");
    for (const line of lines) digest.update(`${line}\n`);
    expect(digest.digest("hex")).toBe(createHash("sha256").update("one\ntwo\n").digest("hex"));
  });

  it("returns every line when the consumer is slower than a 1024-line buffer", async () => {
    const total = 1500;
    const body = Array.from({ length: total }, (_, index) => `line-${index}`).join("\n") + "\n";
    const path = await fixture("slow.txt", body);
    const lines: string[] = [];
    for await (const line of readTextLines(path)) {
      if (lines.length === 1024) await new Promise(resolve => setTimeout(resolve, 30));
      lines.push(line);
    }
    expect(lines).toHaveLength(total);
    expect(lines[0]).toBe("line-0");
    expect(lines[1024]).toBe("line-1024");
    expect(lines[total - 1]).toBe(`line-${total - 1}`);
  });
});
