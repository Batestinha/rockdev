import { readFileSync, writeFileSync } from "node:fs";

function replaceExactlyOnce(file, before, after) {
  const original = readFileSync(file, "utf8");
  if (original.split(before).length !== 2) throw new Error(`${file}: unexpected source asset`);
  writeFileSync(file, original.replace(before, after));
}

replaceExactlyOnce(
  "/tmp/init.js",
  'let I=window.setTimeout(()=>{w.setAttribute("data-state","delayed"),w.replaceChildren("This drawing is taking longer to open. Waiting for Drawpile to finish syncing\\u2026"),w.setAttribute("aria-busy","true")},45e3),U=window.setInterval',
  'let I=window.setTimeout(()=>{window.clearInterval(U),w.remove()},45e3),U=window.setInterval',
);
replaceExactlyOnce(
  "/tmp/init.js",
  'U=window.setInterval(()=>{e._drawpileTopomareReady()&&',
  'U=window.setInterval(()=>{e._drawpileTopomareInitialize(),e._drawpileTopomareReady()&&',
);
replaceExactlyOnce(
  "/tmp/index.html",
  "<title>Drawpile</title>",
  '<title>Drawpile</title><meta name="rockdev-canvas-overlay" content="v3">',
);
