// Lets the deployed editor shell be opened from the unified RockDB as well as RockDev, without a WASM rebuild.
// It is the minified equivalent of rockdev-overlay/application-origins.patch: the one pinned application origin
// becomes a choice from the exact list, made from the browser's own record of the embedding or opening document.
import { readFileSync, writeFileSync } from "node:fs";

export const APPLICATION_ORIGINS = ["https://rockdev.topomare.de", "https://rockdb.topomare.de"];
export const PINNED = '="https://rockdev.topomare.de",';
export const CHOSEN = '=(r=>{let o=' + JSON.stringify(APPLICATION_ORIGINS) + ',i=o[0];try{if(r.parent&&r.parent!==r){let p=r.location.ancestorOrigins;' +
  'if(p&&p.length>0)return o.includes(p[0])?p[0]:i}let p=r.document.referrer;if(typeof p=="string"&&p!==""){let f=new URL(p).origin;' +
  'if(o.includes(f))return f}}catch{}return i})(window),';

export function patchShell(source) {
  if (source.split(PINNED).length !== 2 || source.includes("ancestorOrigins")) throw new Error("init.js: unexpected source asset");
  const patched = source.replace(PINNED, () => CHOSEN);
  // Every use of the origin goes through that one binding; no second copy of the literal may remain outside the list.
  if (patched.split('"https://rockdev.topomare.de"').length !== 2 || patched.split('"https://rockdb.topomare.de"').length !== 2)
    throw new Error("init.js: the application origin is not bound once");
  return patched;
}
export function patchEntry(html) {
  if (html.split("<title>Drawpile</title>").length !== 2 || html.includes("rockdev-application-origins")) throw new Error("index.html: unexpected source asset");
  return html.replace("<title>Drawpile</title>", '<title>Drawpile</title><meta name="rockdev-application-origins" content="v1">');
}

if (process.argv[1] && process.argv[1] === new URL(import.meta.url).pathname) {
  const directory = process.argv[2] ?? "/out/drawpile-web";
  writeFileSync(`${directory}/init.js`, patchShell(readFileSync(`${directory}/init.js`, "utf8")));
  writeFileSync(`${directory}/index.html`, patchEntry(readFileSync(`${directory}/index.html`, "utf8")));
}
