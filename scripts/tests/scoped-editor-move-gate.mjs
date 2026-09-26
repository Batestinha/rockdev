#!/usr/bin/env node
// Accept only measured browser runs against the exact Drawpile release images.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import sharp from "sharp";

const args = process.argv.slice(2);
assert(args.length === 6 && args[0] === "--inventory" && args[2] === "--candidate-linux" &&
  args[4] === "--staged-linux",
"usage: scoped-editor-move-gate.mjs --inventory /absolute/release-inventory.json --candidate-linux /absolute/report.json --staged-linux /absolute/report.json");
const paths = [args[1], args[3], args[5]].map((path) => resolve(path));
assert([args[1], args[3], args[5]].every(isAbsolute));
const [inventory, candidate, stagedLinux] = await Promise.all(paths.map(async (path) =>
  JSON.parse(await readFile(path, "utf8"))));
assert.equal(inventory.schemaVersion, "rockdev.oci-release-inventory.v1");
const expectedImages = Object.fromEntries([["web", "drawpile-web"], ["server", "drawpile-server"]]
  .map(([name, role]) => [name, inventory.artifacts.find((artifact) => artifact.role === role)?.reference]));
for (const image of Object.values(expectedImages)) {
  assert.match(image, /@sha256:[a-f0-9]{64}$/u, "release image is not digest pinned");
}
const screenshotNames = ["before", "blankMove", "blankMoveUndo", "drawn", "noOp", "noOpUndo", "noOpRedo", "moved",
  "undo", "undoDraw", "redoDraw", "redo", "reloaded"];
const fileNames = { before: "before", blankMove: "blank-move", blankMoveUndo: "blank-move-undo",
  drawn: "drawn", noOp: "noop-move",
  noOpUndo: "noop-undo", noOpRedo: "noop-redo", moved: "moved", undo: "undo",
  undoDraw: "undo-draw", redoDraw: "redo-draw", redo: "redo", reloaded: "reloaded" };
function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function validRoi(roi, width, height) {
  assert(roi && [roi.x, roi.y, roi.width, roi.height].every(Number.isSafeInteger));
  assert(roi.x >= 0 && roi.y >= 0 && roi.width > 0 && roi.height > 0);
  assert(roi.x + roi.width <= width && roi.y + roi.height <= height);
}
async function redPixels(bytes, roi) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  validRoi(roi, info.width, info.height);
  const points = [];
  for (let y = roi.y; y < roi.y + roi.height; y += 1) {
    for (let x = roi.x; x < roi.x + roi.width; x += 1) {
      const i = (y * info.width + x) * 4;
      if (data[i] > 160 && data[i] > data[i + 1] * 1.45 &&
          data[i] > data[i + 2] * 1.15 && data[i + 3] > 240) points.push([x, y]);
    }
  }
  return points;
}
function center(points) {
  assert(points.length > 100, "route is not visibly painted in the screenshot");
  return { x: points.reduce((sum, p) => sum + p[0], 0) / points.length,
    y: points.reduce((sum, p) => sum + p[1], 0) / points.length };
}
async function changedPixels(before, after, roi) {
  const metadata = await sharp(before).metadata();
  validRoi(roi, metadata.width, metadata.height);
  const area = { left: roi.x, top: roi.y, width: roi.width, height: roi.height };
  const a = await sharp(before).extract(area).removeAlpha().raw().toBuffer();
  const b = await sharp(after).extract(area).removeAlpha().raw().toBuffer();
  assert.equal(a.length, b.length);
  let count = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2])) > 3) count += 1;
  }
  assert(count / (a.length / 3) < 0.005, "protected screenshot region changed during Move");
  return count;
}
async function verify(report, path, phase, platform, engines) {
  assert.equal(report.passed, true);
  assert.equal(report.phase, phase);
  assert.match(report.fixtureNonce, /^[a-f0-9-]{36}$/u);
  assert.deepEqual(report.reports.map((item) => item.engine).sort(), engines);
  for (const item of report.reports) {
    assert.equal(item.platform, platform);
    assert.deepEqual(item.candidateImages, expectedImages);
    assert.equal(item.finalLeaseReleased, true, "native editor lease remained active after the final Done action");
    assert(item.redPixelCount > 100 && item.otherRedPixelCount > 100 && item.undoDrawPixelCount === 0);
    assert(item.oldPositionOverlap / item.redPixelCount < 0.15);
    assert(item.photoDifference >= 0 && item.otherProblemDifference >= 0);
    assert(Math.abs(item.movedCenter.x - item.drawnCenter.x - item.expectedMove.dx) <= 4);
    assert(Math.abs(item.movedCenter.y - item.drawnCenter.y - item.expectedMove.dy) <= 4);
    assert(distance(item.undoneCenter, item.drawnCenter) <= 3);
    assert(distance(item.redrawnCenter, item.drawnCenter) <= 3);
    assert(distance(item.redoneCenter, item.movedCenter) <= 3);
    assert(distance(item.reloadedCenter, item.movedCenter) <= 3);
    assert.deepEqual(Object.keys(item.screenshots).sort(), [...screenshotNames].sort());
    const screenshots = {};
    for (const name of screenshotNames) {
      const bytes = await readFile(join(dirname(path), `${item.engine}-${fileNames[name]}.png`));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), item.screenshots[name],
        `screenshot ${name} does not match its browser report`);
      screenshots[name] = bytes;
    }
    const points = {};
    for (const name of screenshotNames) points[name] = await redPixels(screenshots[name], item.roi);
    for (const name of ["before", "blankMove", "blankMoveUndo", "noOpUndo", "undoDraw"]) {
      assert.equal(points[name].length, 0, `${name} screenshot contains a route`);
    }
    for (const [name, reported] of [["drawn", item.drawnCenter], ["moved", item.movedCenter],
      ["undo", item.undoneCenter], ["redoDraw", item.redrawnCenter],
      ["redo", item.redoneCenter], ["reloaded", item.reloadedCenter]]) {
      assert(distance(center(points[name]), reported) <= 1, `${name} report disagrees with screenshot`);
    }
    assert(distance(center(points.noOp), item.drawnCenter) <= 3);
    assert(distance(center(points.noOpRedo), item.drawnCenter) <= 3);
    assert.equal(points.moved.length, item.redPixelCount);
    assert.equal((await redPixels(screenshots.before, item.otherProblemRoi)).length,
      item.otherRedPixelCount);
    const drawnSet = new Set(points.drawn.map(([x, y]) => `${x},${y}`));
    assert.equal(points.moved.filter(([x, y]) => drawnSet.has(`${x},${y}`)).length,
      item.oldPositionOverlap);
    assert.equal(await changedPixels(screenshots.drawn, screenshots.moved, item.photoRoi),
      item.photoDifference);
    assert.equal(await changedPixels(screenshots.drawn, screenshots.moved, item.otherProblemRoi),
      item.otherProblemDifference);
  }
}
await verify(candidate, paths[1], "candidate", "linux", ["chromium", "firefox"]);
await verify(stagedLinux, paths[2], "staged", "linux", ["chromium", "firefox"]);
process.stdout.write(JSON.stringify({ passed: true, images: expectedImages,
  browsers: ["candidate/linux/chromium", "candidate/linux/firefox",
    "staged/linux/chromium", "staged/linux/firefox"] }) + "\n");
