import { readFileSync, writeFileSync } from "node:fs";

function replaceExactlyOnce(file, before, after) {
  const original = readFileSync(file, "utf8");
  if (original.split(before).length !== 2) throw new Error(`${file}: unexpected source asset`);
  writeFileSync(file, original.replace(before, after));
}

// The base image already contains the native scoped-layer selection fix. Only
// skip Drawpile's generic welcome screen for the Rockdev-only editor build.
replaceExactlyOnce(
  "/tmp/init.js",
  'e.appendChild(Y()),e.appendChild(pe());let g=a("button",{class:m?"primary":"danger"},[m?"Start":"Start Anyway"]);g.addEventListener("click",c),e.appendChild(g)',
  'e.appendChild(Y()),c()',
);
replaceExactlyOnce(
  "/tmp/index.html",
  "<title>Drawpile</title>",
  '<title>Drawpile</title><meta name="rockdev-auto-start" content="v1">',
);
