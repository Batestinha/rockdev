import { readFileSync, writeFileSync } from "node:fs";

function replaceExactlyOnce(file, before, after) {
  const original = readFileSync(file, "utf8");
  if (original.split(before).length !== 2) throw new Error(`${file}: unexpected source asset`);
  writeFileSync(file, original.replace(before, after));
}

function replaceOneOf(file, candidates, after) {
  const original = readFileSync(file, "utf8");
  const matches = candidates.filter((before) => original.split(before).length === 2);
  if (matches.length !== 1) throw new Error(`${file}: unexpected source asset`);
  writeFileSync(file, original.replace(matches[0], typeof after === "function" ? after(matches[0]) : after));
}

// The base image already contains the native scoped-layer selection fix. Only
// skip Drawpile's generic welcome screen for the Rockdev-only editor build.
replaceOneOf(
  "/tmp/init.js",
  [
    'e.appendChild(Y()),e.appendChild(pe());let g=a("button",{class:m?"primary":"danger"},[m?"Start":"Start Anyway"]);g.addEventListener("click",c),e.appendChild(g)',
    'e.appendChild(Y()),e.appendChild(pe());let g=a("button",{class:w?"primary":"danger"},[w?"Start":"Start Anyway"]);g.addEventListener("click",c),e.appendChild(g)',
    'e.appendChild(Y()),e.appendChild(fe());let f=o("button",{class:b?"primary":"danger"},[b?"Start":"Start Anyway"]);f.addEventListener("click",c),e.appendChild(f)',
    'e.appendChild(Y()),e.appendChild(fe());let h=o("button",{class:w?"primary":"danger"},[w?"Start":"Start Anyway"]);h.addEventListener("click",d),e.appendChild(h)',
  ],
  (before) => `e.appendChild(Y()),${before.match(/addEventListener\("click",([a-z]+)\)/u)[1]}()`,
);
replaceExactlyOnce(
  "/tmp/index.html",
  "<title>Drawpile</title>",
  '<title>Drawpile</title><meta name="rockdev-auto-start" content="v1">',
);
