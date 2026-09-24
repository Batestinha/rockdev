# Scoped editor Move browser gate

Build the Drawpile images locally with `bash scripts/tests/build-scoped-editor-local.sh` from the Rockdev repository. This uses the pinned development toolchain bases and prints local content digests. The local native provisioner can create a synthetic photo and two Drawpile layers in a disposable server: `node scripts/tests/provision-scoped-editor-local.mjs /tmp/fixture-root chromium-photo`; repeat with `firefox-photo` so each engine starts blank. The provisioner requires that local server and its private `native-env` credential file are already running. The local edge can then run as `node --import tsx scripts/tests/scoped-editor-local-edge.mjs /tmp/fixture-root 19443 8081 chromium-photo firefox-photo`; it routes each browser to its own drawing session.

Use `phase: "local"`, `photoSource: "SYNTHETIC_NATIVE_PROVISION"`, and `protectedPhoto: false` for this diagnostic fixture. It exercises the actual WebAssembly client and Drawpile server with pointer actions, but its in-memory launch and native provisioner do not exercise Rockdev's database, editor lease, or protected-media verification. Its report is not accepted by the release gate. The candidate and staged phases require the real synthetic Rockdev launch, verified protected photo, and the exact release images.

The runner uses the exact Drawpile WebAssembly and server images named in its manifest. A disposable fixture must provide a synthetic Rockdev browser session, a real launch and editor lease, a verified protected photo, and two problem layers. The selected problem starts blank; the other problem has a visible line outside the selected line's draw and move area.

The editor requires the canonical `rockdev.topomare.de` and `rockdevdraw.topomare.de` HTTPS origins. Put a disposable TLS edge on a loopback port and start the strict tunnel proxy with `node scripts/tests/scoped-editor-loopback-proxy.mjs 19080 19443`. The edge must serve `https://rockdev.topomare.de/__synthetic_fixture__/identity` as `{ "fixtureKind": "DISPOSABLE_SYNTHETIC", "nonce": "...", "images": { "web": "...@sha256:...", "server": "...@sha256:..." } }`, using the immutable references of the containers it actually started. The proxy refuses all public destinations. Browser contexts ignore only the disposable edge's certificate errors.

Each run takes a JSON manifest with these fields:

```json
{
  "fixtureKind": "DISPOSABLE_SYNTHETIC",
  "phase": "candidate",
  "protectedPhoto": true,
  "problemCount": 2,
  "problemName": "North arete",
  "otherProblemName": "Problem R000002",
  "rockdevUrl": "https://rockdev.topomare.de/browse?view=topos",
  "localProxy": "http://127.0.0.1:19080",
  "fixtureNonce": "10000000-0000-4000-8000-000000000001",
  "images": {
    "web": "example/drawpile-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "server": "example/drawpile-server@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "viewport": { "width": 1280, "height": 900 },
  "roi": { "x": 100, "y": 100, "width": 500, "height": 500 },
  "photoRoi": { "x": 20, "y": 300, "width": 50, "height": 50 },
  "otherProblemRoi": { "x": 600, "y": 300, "width": 50, "height": 50 },
  "draw": { "x1": 180, "y1": 180, "x2": 280, "y2": 260 },
  "move": { "x": 220, "y": 220, "dx": 80, "dy": 40 }
}
```

All rectangles and pointer positions are CSS pixels relative to `#screen`. The local fixture must choose positions that keep the red route clear of the photo and other problem measurement rectangles. Use actual candidate image references for `images`, and set `phase` to `staged` and `stagedImages` to the same digest references for the staged runs.
If the second problem starts blank, set `seedOtherProblem: true`, `otherProblemName`, and `otherDraw` with a line inside `otherProblemRoi`. The runner draws that line through the browser before it opens the target problem.

```sh
node scripts/tests/scoped-editor-move-browser.mjs /absolute/candidate-fixture.json /absolute/candidate-linux
node scripts/tests/scoped-editor-move-browser.mjs /absolute/staged-fixture.json /absolute/staged-linux
```

The candidate and staged report directories must retain their screenshots. Before activation, check both reports against the release inventory:

```sh
node scripts/tests/scoped-editor-move-gate.mjs \
  --inventory /absolute/release/inventory.json \
  --candidate-linux /absolute/candidate-linux/report.json \
  --staged-linux /absolute/staged-linux/report.json
```

The runner drives Draw, Move, Undo, Redo, and reload with browser pointer and button actions. It checks that a Move on a blank problem and a one-pixel drag create no Undo entry, then compares route pixels and protected photo/other problem regions. It writes screenshot digests, measured centroids, and a Playwright trace for each engine. An operator click is not a substitute for these reports.
