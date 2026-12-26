import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { APPLICATION_ORIGINS, CHOSEN, patchEntry, patchShell } from "./application-origin-overlay-patch.mjs";

const [rockdev, rockdb] = APPLICATION_ORIGINS;
const shell = `var Ke="https://rockdevdraw.topomare.de",me="https://rockdev.topomare.de",or=/x/u;window.chosen=me;`;
const choose = window => { window.window = window; runInNewContext(patchShell(shell), window); return window.chosen; };
const embedded = (ancestorOrigins, referrer = "") => choose({ parent: {}, location: ancestorOrigins ? { ancestorOrigins } : {}, document: { referrer }, URL });
const tab = referrer => { const window = { location: { ancestorOrigins: [] }, document: { referrer }, URL }; window.parent = window; return choose(window); };

test("the deployed shell chooses its application from the exact list", () => {
  assert.equal(embedded([rockdb]), rockdb);
  assert.equal(embedded([rockdev]), rockdev);
  assert.equal(embedded([rockdev, rockdb]), rockdev, "The immediate embedder decides");
  assert.equal(embedded(["https://attacker.example"], rockdb + "/"), rockdev, "A foreign embedder never selects an origin");
  assert.equal(embedded(["https://rockdb.topomare.de.attacker.example"]), rockdev);
  assert.equal(embedded(undefined, rockdb + "/"), rockdb, "Without ancestor origins the navigation's referrer is the record");
  assert.equal(embedded(undefined, "https://rockdb.topomare.de.attacker.example/"), rockdev);
  assert.equal(embedded(undefined, "not a url"), rockdev);
  assert.equal(embedded(undefined), rockdev, "The former RockDev editor sends no referrer and stays on RockDev");
  assert.equal(tab(rockdb + "/?page=draw"), rockdb);
  assert.equal(tab("https://rockdevdraw.topomare.de/drawpile/"), rockdev);
  assert.equal(tab(""), rockdev);
  // A document that cannot be read at all still ends on the first application.
  assert.equal(choose({ parent: {}, get location() { throw new Error("blocked"); }, document: {}, URL }), rockdev);
});

test("the patch applies exactly once and refuses anything else", () => {
  const patched = patchShell(shell);
  assert.ok(patched.includes(CHOSEN));
  assert.throws(() => patchShell(patched), /unexpected source asset/);
  assert.throws(() => patchShell("var a=1;"), /unexpected source asset/);
  assert.throws(() => patchShell(shell + 'let again="https://rockdev.topomare.de";'), /not bound once/);
  const entry = patchEntry("<head><title>Drawpile</title></head>");
  assert.match(entry, /<meta name="rockdev-application-origins" content="v1">/);
  assert.throws(() => patchEntry(entry), /unexpected source asset/);
});
